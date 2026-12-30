import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { JwtService } from "@nestjs/jwt";
import { Model, Types } from "mongoose";
import * as bcrypt from "bcryptjs";
import axios from "axios";
import { isIP } from "node:net";
import { Agent as HttpsAgent } from "node:https";
import { createHmac, randomBytes, timingSafeEqual, createHash, createCipheriv, createDecipheriv } from "node:crypto";
import { env } from "../../config/env";
import { AuditService } from "../audit/audit.service";
import { Node, NodeDocument } from "./node.schema";
import { Service, ServiceDocument } from "../services/service.schema";
import { nodeOutageAt, NODE_HEARTBEAT_GRACE_MS } from "../services/plan-clock";
import { Allocation, AllocationDocument } from "../allocations/allocation.schema";

/** Per-node credential issued at enrollment — hashed, never stored raw. */
export const isNativeDedicated=(id:string)=>(process.env.NIMBUS_KVM_NODE_IDS??"").split(",").map(x=>x.trim()).includes(id);

export const hashAgentToken = (token: string) =>
  createHmac("sha256", env.agentSharedSecret).update(token).digest("hex");

const agentEncryptionKey = () => createHash("sha256").update(env.agentSharedSecret).digest();
const encryptAgentToken = (token: string) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", agentEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [iv.toString("hex"), cipher.getAuthTag().toString("hex"), encrypted.toString("hex")].join(".");
};
const decryptAgentToken = (value?: string) => {
  if (!value) throw new BadRequestException("This node must be re-enrolled before control-plane operations can run");
  const [ivHex, tagHex, dataHex] = value.split(".");
  if (!ivHex || !tagHex || !dataHex) throw new BadRequestException("Stored node credential is invalid; re-enroll this node");
  const decipher = createDecipheriv("aes-256-gcm", agentEncryptionKey(), Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, "hex")), decipher.final()]).toString("utf8");
};

/** An explicit private management address, separate from the public allocation IP. */
export function normalizePrivateAgentIp(value: unknown): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") throw new BadRequestException("Enter an RFC1918 private IPv4 address or leave it blank");
  const ip = value.trim();
  if (!ip) return undefined;
  const [a, b] = ip.split(".").map(Number);
  if (isIP(ip) !== 4 || !(a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168))) {
    throw new BadRequestException("Enter an RFC1918 private IPv4 address or leave it blank");
  }
  return ip;
}

export function normalizeGameIngress(value:unknown):string|undefined {
  if(value===undefined||value==="")return undefined;
  if(typeof value!=="string"||! /^[a-z0-9-]{1,63}\.elb\.[a-z0-9-]+\.amazonaws\.com$/.test(value.trim().toLowerCase()))throw new BadRequestException("Enter the AWS Network Load Balancer DNS hostname (no scheme or port)");
  return value.trim().toLowerCase();
}
export interface NodeDto {
  gameIngressHostname?:string;
  provider?: "aws" | "vps";
  autoPublicIpSync?: boolean;
  name: string;
  ip: string;
  agentPrivateIp?: string;
  sshPort: number;
  sshUsername: string;
  os?: string;
  location?: string;
  cpuCores: number;
  ramTotalMb: number;
  diskTotalGb: number;
}

@Injectable()
export class NodesService {
  private readonly planClockLocks=new Map<string,Promise<void>>();
  constructor(
    @InjectModel(Node.name) private readonly nodes: Model<NodeDocument>,
    @InjectModel(Service.name) private readonly services: Model<ServiceDocument>,
    @InjectModel(Allocation.name) private readonly allocations: Model<AllocationDocument>,
    private readonly jwt: JwtService,
    private readonly audit: AuditService,
  ) {}

  async list() {
    await this.nodes.updateMany({ online: true, status: { $ne: "retired" }, lastHeartbeatAt: { $not: { $gte: new Date(Date.now() - 60_000) } } }, { $set: { online: false } });
    const rows = await this.nodes.find({ status: { $ne: "retired" },recycledAt:null }).sort({ name: 1 });
    return Promise.all(rows.map(async node => {
      const connection = await this.connectionStatus(node);
      return { ...node.toObject(), online: connection.status === "online", connection };
    }));
  }

  async get(id: string) {
    const node = await this.nodes.findById(id);
    if (!node) throw new NotFoundException("Node not found");
    return node;
  }

  /** Serialize heartbeat recovery, renewal and expiry claims on each compute node. */
  async withPlanClock<T>(id:string,action:(node:NodeDocument)=>Promise<T>):Promise<T> {
    const previous=this.planClockLocks.get(id)??Promise.resolve();
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve;});
    const tail=previous.then(()=>gate);
    this.planClockLocks.set(id,tail);
    await previous;
    try { return await action(await this.get(id)); }
    finally { release();if(this.planClockLocks.get(id)===tail)this.planClockLocks.delete(id); }
  }

  /** Only finite plans that still had time at outage detection can be paused.
   * Atomic per-document updates make replay safe after process restarts. */
  async pauseNodePlans(node:NodeDocument,now=Date.now()) {
    const outage=nodeOutageAt(node,now);
    if(!outage)return null;
    const start={$max:[outage,{$ifNull:["$createdAt",outage]}]};
    await this.services.collection.updateMany({
      nodeId:node._id,subscriptionStatus:{$in:["active","suspended"]},deletionPending:{$ne:true},
      expiresAt:{$type:"date"},expiryPausedAt:null,
      expiryResumedAt:{$not:{$gte:outage}},
      $expr:{$gt:["$expiresAt",start]},
    },[{$set:{expiryPausedAt:start}}]);
    return outage;
  }

  /** A single atomic write shifts the deadline and clears the pause. */
  async resumeNodePlans(node:NodeDocument,at:Date) {
    await this.services.collection.updateMany({
      nodeId:node._id,subscriptionStatus:{$in:["active","suspended"]},deletionPending:{$ne:true},
      expiryPausedAt:{$type:"date",$lte:at},expiresAt:{$type:"date"},
    },[
      {$set:{expiresAt:{$add:["$expiresAt",{$subtract:[at,"$expiryPausedAt"]}]},expiryResumedAt:at}},
      {$unset:"expiryPausedAt"},
    ]);
  }

  /** Periodic detection catches outages even when no administrators are online. */
  async pauseOfflinePlans() {
    const before=new Date(Date.now()-NODE_HEARTBEAT_GRACE_MS);
    const nodes=await this.nodes.find({$or:[{online:{$ne:true}},{status:"retired"},{lastHeartbeatAt:{$not:{$gt:before}}}]}).select("_id").lean();
    for(const node of nodes) {
      await this.withPlanClock(String(node._id),async current=>{await this.pauseNodePlans(current);});
    }
  }

  /** IP identity is separate from authenticated command access. Neither
   * implies that Internet clients can reach a game port. */
  async connectionStatus(node: NodeDocument) {
    const heartbeatFresh = node.online === true && !!node.lastHeartbeatAt && Date.now() - new Date(node.lastHeartbeatAt).getTime() <= 60_000;
    const observed = node.lastHeartbeat?.publicIpv4;
    const source = node.lastHeartbeat?.publicIpSource;
    const validObservation = heartbeatFresh && typeof observed === "string" && isIP(observed) === 4 && (source === "aws-imdsv2" || source === "https-egress");
    const publicIpStatus = !validObservation ? "unverified" : observed === node.ip ? "matched" : "mismatch";
    const address = { publicIpStatus, observedPublicIp: validObservation ? observed : null, publicIpSource: validObservation ? source : null };
    const addressNote = publicIpStatus === "mismatch"
      ? "Configured public IP differs from the node-reported IPv4. Check the node public IP, allocations and DNS."
      : publicIpStatus === "unverified" ? "Public IPv4 not verified. Upgrade the agent or check its address discovery connectivity."
      : "Configured public IP matches the node observation; public game-port reachability is not verified.";
    if (node.status === "enrolling") return { status: "enrolling", heartbeatFresh: false, agentReachable: null, checkedAt: null, note: "Waiting for node enrollment.", ...address, addressNote };
    if (node.status === "retired" || !heartbeatFresh) return { status: "offline", heartbeatFresh: false, agentReachable: null, checkedAt: null, note: "Heartbeat missing or stale; command connection not verified.", ...address, addressNote };
    const probe = await this.probeAgent(node);
    return {
      status: !probe.reachable || publicIpStatus !== "matched" ? "degraded" : node.maintenanceMode || node.status === "maintenance" ? "maintenance" : "online",
      heartbeatFresh: true,
      agentReachable: probe.reachable,
      checkedAt: new Date().toISOString(),
      note: probe.note,
      ...address, addressNote,
    };
  }

  /** Admin edit of node metadata/capacity. Registration identity is immutable. */
  async updateNode(id: string, dto: Partial<NodeDto>, actorId: string) {
    const node = await this.get(id);
    if (node.status === "retired"||node.recycledAt) throw new BadRequestException("Node is retired or recycled");
    if (dto.ip !== undefined && (typeof dto.ip !== "string" || isIP(dto.ip.trim()) !== 4)) throw new BadRequestException("Enter a valid IPv4 address");
    if (dto.ip !== undefined) dto.ip = dto.ip.trim();
    const privateIp = dto.agentPrivateIp === undefined ? node.agentPrivateIp : normalizePrivateAgentIp(dto.agentPrivateIp);
    if (dto.autoPublicIpSync !== undefined && typeof dto.autoPublicIpSync !== "boolean") throw new BadRequestException("Automatic IP sync must be on or off");
    if ((dto.autoPublicIpSync ?? node.autoPublicIpSync) === true && !privateIp) throw new BadRequestException("Automatic AWS IP sync requires a private agent IPv4");
    if (dto.autoPublicIpSync !== undefined) node.autoPublicIpSync = dto.autoPublicIpSync;
    const editable = ["name", "ip", "sshPort", "sshUsername", "os", "location", "cpuCores", "ramTotalMb", "diskTotalGb"] as const;
    for (const key of editable) {
      if (dto[key] !== undefined) (node as unknown as Record<string, unknown>)[key] = dto[key];
    }
    if (dto.agentPrivateIp !== undefined) node.agentPrivateIp = privateIp;
    if(dto.gameIngressHostname!==undefined)node.gameIngressHostname=normalizeGameIngress(dto.gameIngressHostname);
    if (dto.ip !== undefined || dto.agentPrivateIp !== undefined) {
      node.agentUrl = `https://${privateIp || node.ip}:7443`;
    }
    await node.save();
    await this.audit.log({ actorId, action: "nodes.update", targetType: "node", targetId: id, sensitive: true });
    const connection = await this.connectionStatus(node);
    return { ...node.toObject(), online: connection.status === "online", connection };
  }

  /**
   * Refresh Health: returns the cached heartbeat plus staleness. Heartbeats
   * are pushed by the agent every 15 s; if none arrived within 60 s the node
   * is marked offline. Never fabricates telemetry.
   */
  async refreshHealth(id: string) {
    const node = await this.get(id);
    const staleMs = node.lastHeartbeatAt ? Date.now() - node.lastHeartbeatAt.getTime() : Infinity;
    if (staleMs > 60_000 && node.online) {
      node.online = false;
      await node.save();
    }
    const connection = await this.connectionStatus(node);
    return {
      nodeId: id,
      online: connection.status === "online",
      maintenanceMode: node.maintenanceMode,
      lastHeartbeat: node.lastHeartbeat ?? null,
      lastHeartbeatAt: node.lastHeartbeatAt ?? null,
      heartbeatAgeSeconds: Number.isFinite(staleMs) ? Math.round(staleMs / 1000) : null,
      connection,
      note: !Number.isFinite(staleMs) ? "No heartbeat received." : staleMs > 60_000 || !node.online
        ? "Heartbeat is stale or unavailable."
        : "Heartbeat is fresh; see the separate command connection result.",
    };
  }

  /** Services (workloads) placed on this node. */
  async workloads(id: string) {
    await this.get(id);
    return this.services.find({ nodeId: new Types.ObjectId(id) }, "name type status cpuPercent ramMb diskGb expiresAt");
  }

  /** Port/IP allocations belonging to this node. */
  async listAllocations(id: string) {
    await this.get(id);
    return this.allocations.find({ nodeId: new Types.ObjectId(id) }).populate("serviceId", "name type");
  }

  /**
   * Revoke Credentials: clears the node's agent credential and returns to
   * enrolling state with a fresh single-use enrollment token. The running
   * agent loses API access immediately (its token no longer validates).
   */
  async revokeCredentials(id: string, actorId: string) {
    const node = await this.get(id);
    if (node.status === "retired"||node.recycledAt) throw new BadRequestException("Restore the node or register a new node instead");
    await this.nodes.updateOne({ _id: node._id }, { $unset: { agentTokenHash: "", agentTokenEncrypted: "" } });
    node.status = "enrolling";
    node.online = false;
    await node.save();
    const enrollmentToken = await this.issueEnrollmentToken(node);
    await this.audit.log({
      actorId, action: "nodes.credentials.revoke", targetType: "node", targetId: id, sensitive: true,
    });
    return { revoked: true, enrollmentToken, note: "The running agent is locked out until it re-enrolls with the new token." };
  }

  /**
   * Delete Node — SAFE mode. Refuses while any service (workload) or
   * in-use allocation references the node. Removes only the Control-Plane
   * registration and revokes credentials; the remote machine, its software
   * and all customer data are untouched.
   */
  async nativeCandidates(){
    const ids=(process.env.NIMBUS_KVM_NODE_IDS??"").split(",").map(x=>x.trim()).filter(x=>/^[a-f0-9]{24}$/.test(x)).slice(0,100);
    const rows=await this.nodes.find({_id:{$in:ids},online:true,status:"active",maintenanceMode:false,lastHeartbeatAt:{$gte:new Date(Date.now()-60000)}});
    const result=await Promise.all(rows.map(async n=>await this.services.exists({nodeId:n._id})?null:{nodeId:n._id.toString(),name:n.name}));
    return result.filter((n):n is NonNullable<typeof n>=>n!==null);
  }
  private async assertNoNativeVMs(id:string){
    if(await this.nodes.db.collection("virtual_machines").findOne({nativeNodeId:new Types.ObjectId(id)}))throw new BadRequestException("Native KVM VM assignments remain; reconcile them before removing or recycling the node");
  }
  async removeNode(id: string, mode: "safe" | "force", actor: { id: string; role: string }, confirmName?: string, password?: string, requireRecycled=false) {
    const node = await this.get(id);
    await this.assertNoNativeVMs(id);
    if(requireRecycled&&(!node.recycledAt||node.status!=="maintenance"))throw new BadRequestException("Node is no longer in the recycle bin");
    if (node.status === "retired") throw new BadRequestException("Node is already deleted");

    const services = await this.services.find({ nodeId: node._id }, "name type status");
    const inUseAllocations = await this.allocations.countDocuments({ nodeId: node._id, serviceId: { $ne: null } });

    if (mode === "safe") {
      if (services.length > 0 || inUseAllocations > 0) {
        throw new BadRequestException({
          message: "Safe Delete requires an empty node — migrate or remove its workloads first.",
          workloads: services.map((s) => ({ id: s._id, name: s.name, type: s.type, status: s.status })),
          allocationsInUse: inUseAllocations,
        });
      }
    } else {
      // FORCE: Owner-only, re-authentication + exact node name required.
      if (actor.role !== "owner") {
        throw new ForbiddenException("Force Delete is restricted to the Owner role");
      }
      if (confirmName !== node.name) {
        throw new BadRequestException("Confirmation failed — type the exact node name");
      }
      const actorDoc = await this.nodes.db.collection("users").findOne({ _id: new Types.ObjectId(actor.id) });
      const hash = (actorDoc?.passwordHash as string | undefined) ?? "";
      if (!password || !hash || !(await bcrypt.compare(password, hash))) {
        throw new ForbiddenException("Re-authentication failed — enter your own account password");
      }
    }

    // Control-plane teardown (never touches the remote machine):
    if (mode === "force") {
      // Orphaned workloads are marked suspended so nothing claims a ghost node.
      await this.services.updateMany(
        { nodeId: node._id },
        {
          $set: { status: "suspended", subscriptionStatus: "suspended" },
          $push: { activity: { at: new Date(), action: "node.forceDeleted", ok: false, detail: `Node ${node.name} was force-deleted; migrate this service.` } },
        },
      );
      // Allocations are control-plane records bound to this node — removed
      // with the node in force mode (displayed in the dialog beforehand).
      await this.allocations.deleteMany({ nodeId: node._id });
    }
    const originalName = node.name;
    const wasOnline = node.online;
    const retired=await this.nodes.updateOne({ _id: node._id,...(requireRecycled?{recycledAt:node.recycledAt,status:"maintenance"}:{}) }, { $set: { status: "retired", online: false, name: `retired-${node._id}` }, $unset: { agentTokenHash: "", agentTokenEncrypted: "", enrollmentJtiHash: "",recycledAt:"" } });
    if(requireRecycled&&!retired.modifiedCount)throw new BadRequestException("Node status changed; retry");
    if (mode === "safe") await this.allocations.deleteMany({ nodeId: node._id, serviceId: null });
    await this.audit.log({
      actorId: actor.id,
      action: `nodes.delete.${mode}`,
      targetType: "node",
      targetId: id,
      detail: `node=${originalName} ip=${node.ip} workloads=${services.length} allocationsInUse=${inUseAllocations}`,
      sensitive: true,
    });
    return {
      deleted: true,
      mode,
      node: { id, name: originalName, ip: node.ip },
      affectedWorkloads: mode === "force" ? services.map((s) => s.name) : [],
      note:
        "Control-plane registration removed and credentials revoked. The remote machine, its software, backups and customer data were NOT modified." +
        (wasOnline ? "" : " WARNING: the node was unreachable — remote cleanup could not be verified."),
    };
  }

  async create(dto: NodeDto, actorId: string) {
    if (typeof dto.name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(dto.name.trim()) || dto.name.startsWith("retired-")) throw new BadRequestException("Use a valid node name (1–64 letters, digits, dots, underscores or hyphens)");
    if (typeof dto.ip !== "string" || isIP(dto.ip.trim()) !== 4) throw new BadRequestException("Enter a valid IPv4 address");
    dto = { ...dto, name: dto.name.trim(), ip: dto.ip.trim(), agentPrivateIp: normalizePrivateAgentIp(dto.agentPrivateIp),gameIngressHostname:normalizeGameIngress(dto.gameIngressHostname) };
    if (dto.autoPublicIpSync !== undefined && typeof dto.autoPublicIpSync !== "boolean") throw new BadRequestException("Automatic IP sync must be on or off");
    if (dto.autoPublicIpSync === true && !dto.agentPrivateIp) throw new BadRequestException("Automatic AWS IP sync requires a private agent IPv4");
    const retired = await this.nodes.findOne({ name: dto.name, status: "retired" });
    if (retired) await this.nodes.updateOne({ _id: retired._id, status: "retired" }, { $set: { name: `retired-${retired._id}` }, $unset: { agentTokenHash: "", agentTokenEncrypted: "", enrollmentJtiHash: "" } });
    if (await this.nodes.exists({ name: dto.name })) throw new BadRequestException("Node name is already in use");
    if (await this.nodes.exists({ ip: dto.ip, status: { $ne: "retired" } })) throw new BadRequestException("This server is already registered. Reconnect the existing node instead.");
    const node = await this.nodes.create({
      ...dto,
      provider: dto.provider === "aws" ? "aws" : "vps",
      agentUrl: `https://${dto.agentPrivateIp || dto.ip}:7443`,
      status: "enrolling",
    }).catch((err: { code?: number }) => { if (err.code === 11000) throw new BadRequestException("Node name is already in use"); throw err; });
    const enrollmentToken = await this.issueEnrollmentToken(node);
    await this.audit.log({
      actorId,
      action: "nodes.create",
      targetType: "node",
      targetId: node._id!.toString(),
      sensitive: true,
    });
    return { node, enrollmentToken };
  }

  /** Single-use, short-lived enrollment token signed with the shared secret. */
  async issueEnrollmentToken(node: NodeDocument): Promise<string> {
    const jti = randomBytes(32).toString("hex");
    await this.nodes.updateOne({ _id: node._id, status: "enrolling" }, { $set: { enrollmentJtiHash: hashAgentToken(jti), enrollmentExpiresAt: new Date(Date.now() + env.enrollmentTokenTtlMinutes * 60_000) } });
    return this.jwt.sign(
      { nid: node._id!.toString(), jti },
      {
        secret: env.agentSharedSecret,
        expiresIn: `${env.enrollmentTokenTtlMinutes}m`,
      },
    );
  }

  /** Agent completes enrollment and receives its permanent node credential. */
  async completeEnrollment(nodeId: string, jti: string): Promise<string> {
    if (!/^[a-f\d]{24}$/i.test(nodeId) || typeof jti !== "string" || !jti) throw new BadRequestException("Invalid enrollment credentials");
    const agentToken = randomBytes(32).toString("hex");
    const node = await this.nodes.findOneAndUpdate({ _id: nodeId, status: "enrolling", enrollmentJtiHash: hashAgentToken(jti), enrollmentExpiresAt: { $gt: new Date() } }, { $set: { status: "active", online: false, agentTokenHash: hashAgentToken(agentToken), agentTokenEncrypted: encryptAgentToken(agentToken) }, $unset: { enrollmentJtiHash: "", enrollmentExpiresAt: "", lastHeartbeatAt: "" } });
    if (!node) throw new BadRequestException("Enrollment expired or already used; reconnect the node to generate a fresh command");
    await this.audit.log({ action: "nodes.enrolled", targetType: "node", targetId: nodeId });
    return agentToken;
  }

  /** Heartbeat authentication: agent token checked against stored hash. */
  async authenticateAgent(nodeId: string, token: string): Promise<NodeDocument> {
    if (!/^[a-f\d]{24}$/i.test(nodeId)) throw new NotFoundException("Unknown node");
    const node = await this.nodes.findById(nodeId).select("+agentTokenHash");
    if (!node?.agentTokenHash || node.status === "retired") throw new NotFoundException("Unknown node");
    const expected = Buffer.from(node.agentTokenHash, "hex");
    const provided = Buffer.from(hashAgentToken(token), "hex");
    if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
      throw new BadRequestException("Invalid agent credential");
    }
    return node;
  }

  async heartbeat(
    node: NodeDocument,
    hb: {
      cpuPercent: number;
      ramUsedBytes: number;
      ramTotalBytes: number;
      diskUsedBytes: number;
      diskTotalBytes: number;
      containersRunning: number;
      uptimeSeconds: number;
      agentVersion: string;
      os?: string;
      osVersion?: string;
      architecture?: string;
      publicIpv4?: string;
      publicIpSource?: "aws-imdsv2" | "https-egress";
      serviceRuntime?: Record<string, string>;
      serviceRuntimeComplete?: boolean;
    },
  ) {
    if (!hb || typeof hb !== "object") throw new BadRequestException("Heartbeat payload is required");
    return this.withPlanClock(String(node._id),async current=>{
    if(current.status==="retired")throw new NotFoundException("Unknown node");
    node=current;
    const at=new Date();
    // Recover even if the node went down and returned between sweep intervals.
    if(nodeOutageAt(node,at.getTime())){
      await this.pauseNodePlans(node,at.getTime());
      await this.resumeNodePlans(node,at);
    }
    node.online = true;
    node.lastHeartbeatAt = at;
    if (typeof hb.os === "string" && /^[a-z0-9._-]{1,64}$/i.test(hb.os)) node.detectedOs = hb.os.toLowerCase();
    if (typeof hb.osVersion === "string" && /^[a-z0-9._+-]{1,64}$/i.test(hb.osVersion)) node.osVersion = hb.osVersion;
    if (typeof hb.architecture === "string" && /^[a-z0-9_]{1,32}$/i.test(hb.architecture)) node.architecture = hb.architecture.toLowerCase();
    node.lastHeartbeat = { nodeId: node._id!.toString(), at: new Date().toISOString(), ...hb };
    await node.save();
    return { ok: true, maintenanceMode: node.maintenanceMode };
    });
  }

  async setMaintenance(id: string, mode: boolean, actorId: string) {
    if(typeof mode!=="boolean")throw new BadRequestException("Invalid maintenance state");
    const node = await this.nodes.findOneAndUpdate({_id:id,recycledAt:null,status:{$in:["active","maintenance"]}},{$set:{maintenanceMode:mode,status:mode?"maintenance":"active"}},{new:true});
    if(!node)throw new BadRequestException("Node is not available for maintenance changes");
    await this.audit.log({
      actorId,
      action: mode ? "nodes.maintenance.enable" : "nodes.maintenance.disable",
      targetType: "node",
      targetId: id,
      sensitive: true,
    });
    return node;
  }

  async quotaCapabilities(id:string){
    const node=await this.get(id);
    const reply=await this.agentCall(node,"/services/000000000000000000000000/capabilities",undefined,"GET",8000);
    return {required:reply?.diskQuotaRequired===true,configured:reply?.diskQuotaConfigured===true,status:typeof reply?.diskQuotaStatus==="string"?reply.diskQuotaStatus:"unsupported"};
  }
  async setAgentTarget(id:string,commit:unknown,actorId:string){
    if(typeof commit!=="string"||!/^[a-f0-9]{40}$/.test(commit))throw new BadRequestException("Enter the exact 40-character reviewed main-branch commit SHA");
    const node=await this.nodes.findOneAndUpdate({_id:id,recycledAt:null,status:{$in:["active","maintenance"]}},{$set:{agentTargetCommit:commit,agentTargetSetAt:new Date()}},{new:true});
    if(!node)throw new NotFoundException("Active compute node not found");
    await this.audit.log({actorId,action:"nodes.agent.target",targetType:"node",targetId:id,sensitive:true});
    return {target:node.agentTargetCommit,installed:node.lastHeartbeat?.agentVersion??null};
  }
  async diagnostics(id:string,action:unknown,actorId:string){
    if(typeof action!=="string"||!["uptime","memory","disk","containers"].includes(action))throw new BadRequestException("Unsupported diagnostic");
    const node=await this.get(id);if(node.status==="retired"||node.recycledAt)throw new BadRequestException("Node unavailable");
    await this.audit.log({actorId,action:"nodes.diagnostic."+action,targetType:"node",targetId:id,sensitive:true});
    const result=await this.agentCall(node,"/node/diagnostics",{action},"POST",8000);
    return {output:typeof result?.output==="string"?result.output.slice(0,32768):""};
  }
  async listRecycled(){return this.nodes.find({recycledAt:{$type:"date"},status:"maintenance"}).select("name recycledAt status").sort({recycledAt:-1});}
  async recycleNode(id:string,actorId:string){
    await this.assertNoNativeVMs(id);
    const node=await this.setMaintenance(id,true,actorId);
    const [services,allocations]=await Promise.all([this.services.countDocuments({nodeId:node._id}),this.allocations.countDocuments({nodeId:node._id,serviceId:{$ne:null}})]);
    if(services||allocations)throw new BadRequestException("Node is draining. Move or remove all workloads and allocations before recycling it.");
    const result=await this.nodes.findOneAndUpdate({_id:node._id,status:"maintenance",recycledAt:null},{$set:{recycledAt:new Date(),maintenanceMode:true}},{new:true});
    if(!result)throw new BadRequestException("Node status changed; refresh and retry");
    await this.audit.log({actorId,action:"nodes.recycle",targetType:"node",targetId:id,sensitive:true});return {ok:true};
  }
  async restoreNode(id:string,actorId:string){
    const node=await this.nodes.findOneAndUpdate({_id:id,status:"maintenance",recycledAt:{$type:"date"}},{$unset:{recycledAt:""}},{new:true});
    if(!node)throw new NotFoundException("Recycled node not found");
    await this.audit.log({actorId,action:"nodes.recycle.restore",targetType:"node",targetId:id,sensitive:true});return {ok:true};
  }
  async purgeNode(id:string,actor:{id:string;role:string}){
    const node=await this.get(id);if(!node.recycledAt||node.status!=="maintenance")throw new BadRequestException("Move the empty node to the recycle bin first");
    return this.removeNode(id,"safe",actor,undefined,undefined,true);
  }
  /** Nodes with real capacity for a requested footprint — never overcommits. */
  async findCapacity(ramMb: number, diskGb: number) {
    const nodes = await this.nodes.find({ online: true, status: "active", maintenanceMode: false, lastHeartbeatAt: { $gte: new Date(Date.now() - 60_000) } });
    // Failed first installations without a confirmed container must not block new capacity.
    const services = await this.services.find({ $nor: [{ status: "error", containerId: null, containerAbsentVerified: true }] }, "ramMb diskGb nodeId");
    const usage = new Map<string, { ram: number; disk: number }>();
    for (const s of services as { nodeId: { toString(): string }; ramMb: number; diskGb: number }[]) {
      const key = s.nodeId.toString();
      const cur = usage.get(key) ?? { ram: 0, disk: 0 };
      cur.ram += s.ramMb;
      cur.disk += s.diskGb;
      usage.set(key, cur);
    }
    const verified = await Promise.all(nodes.filter(n=>!isNativeDedicated(n._id.toString())).map(async n => ({ n, connection: await this.connectionStatus(n) })));
    return verified.filter(entry => entry.connection.status === "online").map(entry => entry.n)
      .filter((n) => {
        const used = usage.get(n._id!.toString()) ?? { ram: 0, disk: 0 };
        return n.ramTotalMb - used.ram >= ramMb && n.diskTotalGb - used.disk >= diskGb;
      })
      .map((n) => {
        const used = usage.get(n._id!.toString()) ?? { ram: 0, disk: 0 };
        return {
          nodeId: n._id!.toString(),
          name: n.name,
          ramAllocatedMb: used.ram,
          ramTotalMb: n.ramTotalMb,
          diskAllocatedGb: used.disk,
          diskTotalGb: n.diskTotalGb,
          healthy: true, // only verified responsive, non-maintenance nodes reach this mapping
        };
      }).sort((a,b)=>{
        const load=(x:typeof a)=>Math.max((x.ramAllocatedMb+ramMb)/Math.max(1,x.ramTotalMb),(x.diskAllocatedGb+diskGb)/Math.max(1,x.diskTotalGb));
        return load(a)-load(b)||a.nodeId.localeCompare(b.nodeId);
      });
  }

  /** Test the actual authenticated panel-to-agent route, not the reverse heartbeat. */
  async checkAgent(id: string) {
    return this.probeAgent(await this.get(id));
  }

  private async probeAgent(node: NodeDocument) {
    if (node.status === "retired") return { reachable: false, note: "Node is retired." };
    try {
      const reply = await this.agentCall(node, "/services/000000000000000000000000/capabilities", undefined, "GET", 5_000);
      if (reply?.minecraftPortPublishing === true) return { reachable: true, note: "Authenticated panel-to-agent connection succeeded." };
      return { reachable: false, note: "Unexpected agent capabilities response. Check the configured agent address and upgrade the agent." };
    } catch (error) {
      if (error instanceof BadRequestException) return { reachable: false, note: "Node credential is unavailable or invalid. Reconnect the node." };
      if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        if (status === 401 || status === 403) return { reachable: false, note: "Agent rejected its credentials. Reconnect the node." };
        if (status === 404 || status === 405) return { reachable: false, note: "Agent capability endpoint unavailable. Check the configured address and upgrade the agent." };
        if (!error.response) return { reachable: false, note: "Panel cannot reach the compute agent on TCP 7443. Check its private agent IP, security group, firewall and listener. A fresh heartbeat alone does not prove this connection." };
        return { reachable: false, note: `Agent connection test failed (HTTP ${status}). Check the agent logs.` };
      }
      return { reachable: false, note: "Agent connection test failed. Check node credentials and panel logs." };
    }
  }

  /** Authenticated command to a node agent (never the control plane shell). */
  async agentCall(node: NodeDocument, path: string, body?: unknown, method: "GET" | "POST" = "POST", timeoutMs = 15_000, verifiedCA?: Buffer) {
    const credential = await this.nodes.findById(node._id).select("+agentTokenEncrypted");
    const token = decryptAgentToken(credential?.agentTokenEncrypted);
    const res = await axios({
      method,
      url: `${node.agentUrl}${path}`,
      data: body,
      headers: { authorization: `Bearer ${token}`, "x-nimbus-node": node._id!.toString() },
      timeout: timeoutMs,
      maxRedirects: 0,
      proxy: false,
      // Agents use self-signed certificates scoped to their own IP
      httpsAgent: new HttpsAgent(verifiedCA ? { ca: verifiedCA, rejectUnauthorized: true } : { rejectUnauthorized: false }),
    });
    return res.data;
  }

  /** Binary file transfer; caller has already checked service ownership and size. */
  async uploadServiceFile(node: NodeDocument, serviceId: string, path: string, data: Buffer | import("node:stream").Readable, size: number = Buffer.isBuffer(data) ? data.length : -1) {
    const credential = await this.nodes.findById(node._id).select("+agentTokenEncrypted");
    const token = decryptAgentToken(credential?.agentTokenEncrypted);
    const result = await axios.post(`${node.agentUrl}/files/${serviceId}/upload?path=${encodeURIComponent(path)}`, data, {
      headers: { authorization: `Bearer ${token}`, "x-nimbus-node": node._id!.toString(), "content-type": "application/octet-stream", "content-length": String(size) },
      timeout: 300_000, maxBodyLength: 100 * 1024 * 1024, maxRedirects: 0, proxy: false,
      httpsAgent: new HttpsAgent({ rejectUnauthorized: false }),
    });
    return result.data;
  }

  /** Stream an authorized file (or folder ZIP) without buffering it in the API. */
  async streamServiceFile(node: NodeDocument, serviceId: string, path: string, signal: AbortSignal) {
    const credential = await this.nodes.findById(node._id).select("+agentTokenEncrypted");
    const token = decryptAgentToken(credential?.agentTokenEncrypted);
    return axios.get(`${node.agentUrl}/files/${serviceId}/download?path=${encodeURIComponent(path)}`, {
      headers: { authorization: `Bearer ${token}`, "x-nimbus-node": node._id!.toString() },
      responseType: "stream", timeout: 120_000, signal, maxRedirects: 0, proxy: false,
      httpsAgent: new HttpsAgent({ rejectUnauthorized: false }),
    });
  }

  async streamBackupArchive(node: NodeDocument, serviceId: string, backupId: string) {
    const credential = await this.nodes.findById(node._id).select("+agentTokenEncrypted");
    const token = decryptAgentToken(credential?.agentTokenEncrypted);
    return axios.post(`${node.agentUrl}/backups/download`, { serviceId, backupId }, {
      headers: { authorization: `Bearer ${token}`, "x-nimbus-node": node._id!.toString() },
      responseType: "stream", timeout: 600_000, maxRedirects: 0, proxy: false,
      httpsAgent: new HttpsAgent({ rejectUnauthorized: false }),
    });
  }

  /** Download a completed archive from the authenticated node agent. */
  async downloadBackupArchive(node: NodeDocument, serviceId: string, backupId: string): Promise<Buffer> {
    const credential = await this.nodes.findById(node._id).select("+agentTokenEncrypted");
    const token = decryptAgentToken(credential?.agentTokenEncrypted);
    const response = await axios({
      method: "POST",
      url: `${node.agentUrl}/backups/download`,
      data: { serviceId, backupId },
      headers: { authorization: `Bearer ${token}`, "x-nimbus-node": node._id!.toString() },
      timeout: 10 * 60 * 1000,
      maxRedirects: 0,
      proxy: false,
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
      responseType: "arraybuffer",
      httpsAgent: new HttpsAgent({ rejectUnauthorized: false }),
    });
    return Buffer.from(response.data);
  }

  async markOffline(id: string) {
    await this.nodes.updateOne({ _id: id }, { online: false });
  }
}

