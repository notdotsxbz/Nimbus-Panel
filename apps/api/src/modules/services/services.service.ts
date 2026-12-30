import { SERVICE_PERMISSIONS, delegatedPermissions, type ServicePermission } from "./service-permissions";
import { customMinecraftHostname, MinecraftAliasesService } from "../domains/minecraft-aliases.service";
import { env } from "../../config/env";
import { minecraftRuntime, isMinecraftImage, applyMinecraftMemory, installationRequestTimeout } from "../software/minecraft-runtime";
import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import axios from "axios";
import { Model, Types } from "mongoose";
import type { PowerAction, ServiceStatus, ServiceType } from "@nimbus/shared";
import { canTransition } from "@nimbus/shared";
import { AuditService } from "../audit/audit.service";
import { AllocationsService } from "../allocations/allocations.service";
import { NodesService, isNativeDedicated } from "../nodes/nodes.service";
import type { AuthUser } from "../../common/auth.decorators";
import { isStaffRole } from "../../common/auth.decorators";
import { Service, ServiceDocument } from "./service.schema";
import { nodeOutageAt, planExpired, planDeadline, visiblePause } from "./plan-clock";
import { User, UserDocument } from "../users/user.schema";

export const PLAN_DAY_MS = 86_400_000;
export const PLAN_MONTH_MS = 31 * PLAN_DAY_MS;
export function dailyExpiry(days: number, from = Date.now()): Date {
  if (!Number.isInteger(days) || days < 1 || days > 3650) throw new BadRequestException("Duration must be 1–3650 days");
  return new Date(from + days * PLAN_DAY_MS);
}
export function monthlyExpiry(months: number, from = Date.now()): Date {
  if (!Number.isInteger(months) || months < 1 || months > 120) throw new BadRequestException("Plan duration must be 1–120 months (31 days each)");
  return new Date(from + months * PLAN_MONTH_MS);
}

export const EXPIRY_GRACE_MS = 7 * PLAN_DAY_MS;
const RETENTION_LEASE_MS = 2 * 60_000;
const INSTALLATION_LEASE_MS = 40 * 60_000; // longer than the longest agent installation request

const SERVICE_TYPES = ["minecraft", "discord", "website", "backend", "nodejs", "python", "vps", "vds", "mongodb", "database", "docker", "custom", "lavalink"] as const satisfies readonly ServiceType[];

function isServiceType(value: unknown): value is ServiceType {
  return SERVICE_TYPES.some(type => type === value);
}

export interface CreateServiceDto {
  name: string;
  type: string;
  ownerId: string;
  nodeId: string;
  cpuPercent: number;
  ramMb: number;
  diskGb: number;
  dockerImage: string;
  startupCommand?: string[];
  envVars?: Record<string, string>;
  software?: string;
  softwareVersion?: string;
  subdomain?: string;
  expiresAt?: string;
  durationDays?: number;
  durationMonths?: number; // legacy API compatibility
  versionProbe?: string;
  expectedVersion?: string;
}

/** Return known agent diagnostics only; never expose arbitrary upstream bodies or credentials. */
function installationFailure(error: unknown): string {
  if (axios.isAxiosError(error)) {
    const body = error.response?.data;
    if (typeof body === "string") {
      const message = body.trim();
      const allowed = [
        "container installation failed (Docker run); check image availability, resource limits and existing container name",
        "container inspection or image verification failed",
        "container stopped during startup; check container logs and memory allocation",
        "new container failed image/running/health verification",
        "new container environment verification failed",
        "new container failed application version verification",
      ];
      if (allowed.includes(message) || /^container health check did not become healthy: (starting|unhealthy|healthy)$/.test(message)) return message;
    }
    if (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT") return "Node installation request timed out; check the node connection and container state before retrying";
    if (!error.response) return "Unable to reach the compute agent; verify node address and TCP 7443";
    return "Compute agent returned HTTP " + error.response.status + "; inspect the node container state";
  }
  return error instanceof BadRequestException ? error.message : "Installation failed; inspect the node container state";
}

/** A runtime observation is independent of the persisted lifecycle state.
 * Never turn an unreachable node or an old agent into a green status. */
export function serviceRuntimeStatus(service: { _id: unknown; status: string; type: string; activity?: {at:Date;action:string;ok:boolean}[] }, node: {
  status?: string; online?: boolean; lastHeartbeatAt?: Date; ip?: string;
  lastHeartbeat?: { serviceRuntime?: Record<string, string>; serviceRuntimeComplete?: boolean; publicIpv4?: string; publicIpSource?: string };
} | null, now = Date.now()): string {
  if (!["online", "offline"].includes(service.status)) return service.status;
  if (!node || node.status === "retired" || node.online !== true || !node.lastHeartbeatAt ||
      !Number.isFinite(new Date(node.lastHeartbeatAt).getTime()) ||
      now - new Date(node.lastHeartbeatAt).getTime() > 60_000) return "node-offline";
  // A heartbeat captured before the latest confirmed power action describes
  // the previous container state. Do not display it as fresh verification.
  const confirmed = [...(service.activity??[])].reverse().find(a=>a.ok&&["start.confirmed","stop.confirmed","restart.confirmed"].includes(a.action));
  if(confirmed&&new Date(confirmed.at).getTime()>new Date(node.lastHeartbeatAt).getTime()){
    if(confirmed.action==="stop.confirmed"&&service.status==="offline")return "offline";
    if(confirmed.action!=="stop.confirmed"&&service.status==="online")return "running-unverified";
    return "unverified";
  }
  if (node.lastHeartbeat?.serviceRuntimeComplete !== true) return "unverified";
  // MongoDB/Mongoose can omit an empty object. The explicit completion flag
  // differentiates an empty successful inventory from an unavailable engine.
  const inventory = node.lastHeartbeat.serviceRuntime ?? {};
  if (typeof inventory !== "object" || Array.isArray(inventory)) return "unverified";
  const id = String(service._id);
  const state = Object.prototype.hasOwnProperty.call(inventory, id) ? inventory[id] : "stopped";
  if (state === "stopped") return "offline";
  if (state === "starting" || state === "unhealthy" || state === "paused") return state;
  if (state !== "healthy" && state !== "running") return "unverified";
  if (service.type !== "minecraft") return "running";
  if (!node.lastHeartbeat?.publicIpv4 || !["aws-imdsv2","https-egress"].includes(node.lastHeartbeat.publicIpSource ?? "")) return "unverified";
  if (node.lastHeartbeat.publicIpv4 !== node.ip) return "ip-mismatch";
  return state === "healthy" ? "healthy" : "running-unverified";
}

@Injectable()
export class ServicesService implements OnModuleInit, OnModuleDestroy {
  private expiryTimer?: ReturnType<typeof setInterval>;
  private sweeping = false;
  private deletionTimer?: ReturnType<typeof setInterval>;
  private processingDeletion = false;
  private installationTimer?: ReturnType<typeof setInterval>;
  private processingInstallation = false;

  onModuleInit() {
    void this.runExpirySweep();
    this.expiryTimer = setInterval(() => { void this.runExpirySweep(); }, 60_000);
    this.expiryTimer.unref?.();
    this.deletionTimer = setInterval(() => { void this.runDeletionQueue(); }, 5_000);
    this.deletionTimer.unref?.();
    void this.runDeletionQueue();
    this.installationTimer = setInterval(() => { void this.runInstallationQueue(); }, 5_000);
    this.installationTimer.unref?.();
    void this.runInstallationQueue();
  }

  onModuleDestroy() {
    if (this.expiryTimer) clearInterval(this.expiryTimer);
    if (this.deletionTimer) clearInterval(this.deletionTimer);
    if (this.installationTimer) clearInterval(this.installationTimer);
  }

  private async runExpirySweep() {
    if (this.sweeping) return;
    this.sweeping = true;
    try { await this.nodes.pauseOfflinePlans(); await this.expireSweep(); await this.retentionSweep(); }
    catch (error) { console.error("Service expiry sweep failed", error); }
    finally { this.sweeping = false; }
  }

  constructor(
    @InjectModel(Service.name) private readonly services: Model<ServiceDocument>,
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    private readonly nodes: NodesService,
    private readonly audit: AuditService,
    private readonly minecraftAliases: MinecraftAliasesService,
    private readonly allocations: AllocationsService,
  ) {}

  /** Customers see only their own services; staff sees all. */
  async listFor(user: AuthUser, filter: Record<string, unknown> = {}, permission?: ServicePermission) {
    const query: Record<string, unknown> = isStaffRole(user.role) ? { ...filter } : { $and: [filter, {recycledAt:null}, permission ? {$or:[{ownerId:new Types.ObjectId(user.id)},{type:"minecraft",subscriptionStatus:"active",deletionPending:{$ne:true},$or:[{expiresAt:null},{expiresAt:{$gt:new Date()}},{expiryPausedAt:{$ne:null},$expr:{$gt:["$expiresAt","$expiryPausedAt"]}}],delegates:{$elemMatch:{userId:new Types.ObjectId(user.id),permissions:permission}}}]} : {ownerId:new Types.ObjectId(user.id)}] };
    return this.services.find(query).populate("nodeId", "name location online").limit(200);
  }

  /** Public reads attach a fresh, sanitized status without modifying lifecycle records. */
  private async runtimeViews(rows: ServiceDocument[], user?: AuthUser) {
    const nodeIds = rows.map(row => String((row.nodeId as unknown as { _id?: unknown })?._id ?? row.nodeId));
    const nodes = new Map(await Promise.all([...new Set(nodeIds)].map(async id =>
      [id, await this.nodes.get(id).catch(() => null)] as const)));
    return rows.map((row, index) => {
      const node=nodes.get(nodeIds[index])??null;
      const runtimeStatus = serviceRuntimeStatus(row, node);
      const expiryPausedAt=visiblePause(row,node);
      if (user && !isStaffRole(user.role) && String(row.ownerId) !== user.id) {
        return {_id:row._id,name:row.name,type:row.type,status:row.status,runtimeStatus,ramMb:row.ramMb,diskGb:row.diskGb,cpuPercent:row.cpuPercent,software:row.software,softwareVersion:row.softwareVersion,expiresAt:row.expiresAt,expiryPausedAt,access:{delegated:true,permissions:delegatedPermissions(row,user.id)}};
      }
      return {...row.toObject(),runtimeStatus,expiryPausedAt};
    });
  }

  async listLive(user: AuthUser) { return this.runtimeViews(await this.listFor(user, {}, "overview"), user); }

  async getLive(id: string, user: AuthUser) {
    return (await this.runtimeViews([await this.get(id, user, "overview")], user))[0];
  }

  /** Ownership-enforced read — the base for every per-service operation. */
  async get(id: string, user: AuthUser, permission?: ServicePermission | ServicePermission[]): Promise<ServiceDocument> {
    const service = await this.services.findById(id);
    if (!service || (service.recycledAt && !isStaffRole(user.role))) throw new NotFoundException("Service not found");
    const owner = (service.ownerId as Types.ObjectId).toString();
    if (!isStaffRole(user.role) && owner !== user.id) {
      const granted = delegatedPermissions(service,user.id);
      if (!permission || !(Array.isArray(permission)?permission:[permission]).some(p=>granted.includes(p))) throw new ForbiddenException("You do not have permission for this service operation");
    }
    if(service.migrationTargetId)throw new BadRequestException("Service is locked for node migration");
    return service;
  }

  private async accessOwner(id:string, actor:AuthUser) {
    const svc=await this.get(id,actor);
    if(svc.type!=="minecraft" || String(svc.ownerId)!==actor.id || svc.deletionPending) throw new ForbiddenException("Only the Minecraft service owner can manage access");
    return svc;
  }
  async listAccess(id:string,actor:AuthUser) {
    const svc=await this.accessOwner(id,actor);
    const grants=svc.delegates??[];
    const users=await this.users.find({_id:{$in:grants.map(g=>g.userId)}}).select("email username").lean();
    return grants.map(g=>({userId:String(g.userId),email:users.find(u=>String(u._id)===String(g.userId))?.email??"Unavailable",permissions:g.permissions}));
  }
  async grantAccess(id:string,actor:AuthUser,email:unknown,permissions:unknown) {
    const svc=await this.accessOwner(id,actor);
    if(typeof email!=="string" || email.length>254 || !Array.isArray(permissions) || permissions.some(p=>!SERVICE_PERMISSIONS.includes(p))) throw new BadRequestException("Invalid email or permissions");
    const target=await this.users.findOne({email:email.trim().toLowerCase(),role:"customer",suspended:{$ne:true},deletedAt:null});
    if(!target || String(target._id)===actor.id) throw new BadRequestException("Choose another active customer account");
    const granted=[...new Set(["overview",...permissions])];
    const remaining={$filter:{input:{$ifNull:["$delegates",[]]},as:"g",cond:{$ne:["$$g.userId",target._id]}}};
    const updated=await this.services.db.collection("services").findOneAndUpdate({_id:svc._id,ownerId:svc.ownerId,deletionPending:{$ne:true},$expr:{$lt:[{$size:remaining},20]}},[{$set:{updatedAt:new Date(),delegates:{$concatArrays:[remaining,{$literal:[{userId:target._id,permissions:granted}]}]}}}],{returnDocument:"after"});
    if(!updated) throw new BadRequestException("Access limit reached or service changed");
    await this.audit.log({actorId:actor.id,action:"services.access.grant",targetId:id,detail:String(target._id),sensitive:true});
    return this.listAccess(id,actor);
  }
  async revokeAccess(id:string,actor:AuthUser,userId:string) {
    const svc=await this.accessOwner(id,actor);
    if(!Types.ObjectId.isValid(userId)) throw new BadRequestException("Invalid user ID");
    await this.services.updateOne({_id:svc._id,ownerId:svc.ownerId},{$pull:{delegates:{userId:new Types.ObjectId(userId)}}});
    await this.audit.log({actorId:actor.id,action:"services.access.revoke",targetId:id,detail:userId,sensitive:true});
    return this.listAccess(id,actor);
  }

  async create(dto: CreateServiceDto, actor: AuthUser, operation?: Service["installationOperation"]) {
    if (dto.ramMb <= 0 || dto.diskGb <= 0) throw new BadRequestException("Invalid resource limits");
    if ([dto.durationDays, dto.durationMonths, dto.expiresAt].filter(value => value !== undefined).length > 1) throw new BadRequestException("Choose only one duration or expiry date");
    const planEnd = dto.durationDays !== undefined ? dailyExpiry(dto.durationDays) : dto.durationMonths !== undefined ? monthlyExpiry(dto.durationMonths) : undefined;
    if (dto.expiresAt !== undefined && (!Number.isFinite(Date.parse(dto.expiresAt)) || Date.parse(dto.expiresAt) <= Date.now())) throw new BadRequestException("Expiry must be a future date");
    if (["vps", "vds"].includes(String(dto.type ?? "").toLowerCase())) throw new BadRequestException("VPS/VDS provisioning is unavailable until a KVM/libvirt provider and virtualization Node Agent are installed and verified. This endpoint provisions Docker workloads only.");
    if (!isServiceType(dto.type)) throw new BadRequestException("Unsupported service type");
    const customer = await this.users.findById(dto.ownerId);
    if (!customer || customer.role !== "customer" || customer.suspended || customer.deletedAt) throw new BadRequestException("Choose an active customer account");
    const node = await this.nodes.get(dto.nodeId);
    if(isNativeDedicated(dto.nodeId))throw new BadRequestException("This node is reserved for native KVM virtual machines");
    if (!node.lastHeartbeatAt || Date.now() - new Date(node.lastHeartbeatAt).getTime() > 60_000) {
      throw new BadRequestException("Node Agent heartbeat is missing or stale. Bring the compute node online before provisioning.");
    }
    if (!node.online || node.maintenanceMode) {
      throw new BadRequestException("Node is offline or in maintenance mode");
    }
    if (dto.type === "minecraft") {
      const connection = await this.nodes.connectionStatus(node);
      if (connection.status !== "online") throw new BadRequestException("Node is not verified for new Minecraft services. " + (connection.agentReachable ? connection.addressNote : connection.note));
    }
    let [ram, disk] = await Promise.all([this.allocatedRam(dto.nodeId), this.allocatedDisk(dto.nodeId)]);
    if (ram + dto.ramMb > node.ramTotalMb || disk + dto.diskGb > node.diskTotalGb) {
      // Reconcile a bounded batch of older failed installs before rejecting capacity.
      const failed = await this.services.find({nodeId:node._id,status:"error",containerId:null,containerAbsentVerified:{$ne:true},deletionPending:{$ne:true}}).limit(20);
      await Promise.all(failed.map(async row => {
        const presence = await this.nodes.agentCall(node,`/services/${row._id}/presence`,undefined,"GET",3000).catch(()=>null);
        if (presence?.absent === true) await this.services.updateOne({_id:row._id,status:"error",containerId:null,deletionPending:{$ne:true}},{$set:{containerAbsentVerified:true}});
      }));
      [ram,disk] = await Promise.all([this.allocatedRam(dto.nodeId),this.allocatedDisk(dto.nodeId)]);
    }
    if (ram + dto.ramMb > node.ramTotalMb) throw new BadRequestException(`Insufficient RAM capacity on node: ${ram} MiB reserved + ${dto.ramMb} MiB requested exceeds ${node.ramTotalMb} MiB total. Only agent-verified absent failed installs release reservations.`);
    if (disk + dto.diskGb > node.diskTotalGb) throw new BadRequestException(`Insufficient disk capacity on node: ${disk} GiB reserved + ${dto.diskGb} GiB requested exceeds ${node.diskTotalGb} GiB total.`);

    const subdomain = dto.type==="minecraft" && dto.subdomain ? customMinecraftHostname(dto.subdomain,"example.invalid").split(".")[0] : undefined;
    const service = await this.services.create({
      ...dto,
      type: dto.type,
      delegates: [], subdomain, minecraftAddressPending: dto.type==="minecraft", minecraftAddressError: undefined, minecraftAddressCheckedAt: undefined,
      expiresAt: planEnd ?? (dto.expiresAt ? new Date(dto.expiresAt) : undefined),
      envVars: new Map(Object.entries(dto.envVars ?? {})),
      ownerId: new Types.ObjectId(dto.ownerId),
      nodeId: new Types.ObjectId(dto.nodeId),
      startupCommand: dto.startupCommand ?? [],
      status: "installing" as ServiceStatus,
      subscriptionStatus: "active",
      ...(operation ? { installationQueuedAt: new Date(), installationOperation: operation } : {}),
    });
    if (!operation) await this.installExisting(service, node, dto.versionProbe ?? "", dto.expectedVersion ?? "");
    await this.audit.log({
      actorId: actor.id,
      action: "services.create",
      targetType: "service",
      targetId: service._id!.toString(),
      sensitive: true,
    });
    return service;
  }

  /** Persisted install queue: browser disconnects do not cancel Docker work.
   * Interrupted work is not replayed automatically because a container may exist. */
  async runInstallationQueue() {
    if (this.processingInstallation) return;
    this.processingInstallation = true;
    try {
      const now = new Date();
      // Recover an interrupted job conservatively; never claim container absence.
      await this.services.updateMany({
        status: "installing", installationQueuedAt: { $exists: true }, installationLeaseUntil: { $lte: now },
      }, { $set: { status: "error", containerAbsentVerified: false }, $push: { activity: { at: now, action: "install", ok: false, detail: "Installation interrupted before confirmation; verify container state before retrying." } } });
      const finished = await this.services.findOne({ installationQueuedAt: { $exists: true }, status: { $in: ["online", "error", "offline", "suspended"] } });
      if (finished) await this.finishInstallationJob(finished);
      const lease = new Date(Date.now() + INSTALLATION_LEASE_MS);
      const row = await this.services.findOneAndUpdate({
        status: "installing", installationQueuedAt: { $exists: true }, installationLeaseUntil: null,
        deletionPending: { $ne: true },
      }, { $set: { installationLeaseUntil: lease } }, { new: true, sort: { installationQueuedAt: 1 } });
      if (!row) return;
      try {
        if (row.subscriptionStatus !== "active" || planExpired(row,now.getTime())) throw new BadRequestException("Service allocation has expired or is inactive.");
        const node = await this.nodes.get(row.nodeId.toString());
        if (!node.online || node.status !== "active" || node.maintenanceMode || !node.lastHeartbeatAt || Date.now() - new Date(node.lastHeartbeatAt).getTime() > 60_000) throw new BadRequestException("Compute node is offline or in maintenance; reconnect and retry.");
        const connection = await this.nodes.checkAgent(row.nodeId.toString());
        if (!connection.reachable) throw new BadRequestException(connection.note);
        if (row.reinstallationRequested) {
          // Resolve the runtime before stopping any existing container.
          const version = row.expectedVersion || row.softwareVersion;
          if (!version || !isMinecraftImage(row.dockerImage)) throw new BadRequestException("Verified Minecraft software/version required for reinstall");
          const environment = Object.fromEntries(row.envVars ?? new Map<string, string>());
          const runtimeImage = await minecraftRuntime(version, environment.TYPE ?? "VANILLA", environment);
          applyMinecraftMemory(environment, row.ramMb);
          if (row.replacementAllocationId) await this.claimReplacementAllocation(row);
          const prepared = await this.nodes.agentCall(node, `/services/${row._id}/prepare-reinstall`, undefined, "POST", 180_000).catch(() => null);
          if (prepared?.absenceVerified !== true || prepared?.dataRetained !== true) throw new BadRequestException("Node did not confirm safe reinstall preparation; update the node agent");
          row.dockerImage = runtimeImage;
          row.envVars = new Map(Object.entries(environment));
          row.versionProbe = "minecraft-log";
          row.expectedVersion = version;
          row.containerId = undefined;
          row.containerAbsentVerified = true;
          await row.save();
          if (row.replacementAllocationId) await this.switchAllocationAfterAbsence(row);
        }
        await this.installExisting(row, node, row.versionProbe ?? "", row.expectedVersion ?? "");
      } catch (error) {
        row.status = "error";
        row.activity.push({ at: new Date(), action: "install", ok: false, detail: installationFailure(error) });
        await row.save();
      }
      await this.finishInstallationJob(row);
    } catch {
      console.error("Installation queue could not complete; persisted job retained for recovery.");
    } finally { this.processingInstallation = false; }
  }

  private async finishInstallationJob(row: ServiceDocument) {
    const job = row.installationOperation;
    if (job) {
      const success = row.status === "online" && !!row.containerId;
      const completedAt = new Date();
      const detail = [...(row.activity ?? [])].reverse().find(item => item.action === "install" && !item.ok)?.detail;
      // Idempotent history write; a crash between this write and marker cleanup is safe.
      await this.services.db.collection("software_operations").updateOne({ _id: job.id }, {
        $setOnInsert: {
          serviceId: row._id, requestedBy: job.requestedBy, softwareId: job.softwareId, versionId: job.versionId,
          previousSoftware: "", previousVersion: "", requestedSoftware: row.software ?? "", requestedVersion: row.softwareVersion ?? "",
          startedAt: row.installationLeaseUntil ? new Date(Math.max(row.installationQueuedAt?.getTime() ?? 0, row.installationLeaseUntil.getTime() - INSTALLATION_LEASE_MS)) : row.installationQueuedAt,
          createdAt: row.installationQueuedAt,
        },
        $set: {
          status: success ? "completed" : "failed", progress: success ? 100 : 0,
          error: success ? "" : detail ?? "Initial installation did not complete; service status: " + row.status,
          warning: row.versionProbe ? "" : "Container/image verified without an application-specific version probe",
          verification: { containerId: row.containerId ?? "", installedImage: row.dockerImage, containerRunning: success, versionProbe: row.versionProbe || null, versionVerified: row.versionProbe ? success : null },
          completedAt, updatedAt: completedAt,
        },
      }, { upsert: true });
    }
    await this.services.updateOne({ _id: row._id, installationQueuedAt: row.installationQueuedAt, status: row.status }, {
      $unset: { installationQueuedAt: "", installationLeaseUntil: "", installationOperation: "", reinstallationRequested: "" },
    });
  }

  /** Only administrators can queue a port change. The worker removes the old
   * container without deleting data before the old lease can be released. */
  async replaceAllocation(id: string, allocationId: string, actor: AuthUser) {
    if (!["owner", "admin"].includes(actor.role)) throw new ForbiddenException("Administrator required");
    if (typeof allocationId !== "string" || !Types.ObjectId.isValid(allocationId)) throw new BadRequestException("Invalid replacement allocation");
    const service = await this.get(id, actor);
    if (service.type !== "minecraft" || !isMinecraftImage(service.dockerImage) || !["online", "offline", "error"].includes(service.status) ||
        service.installationQueuedAt || service.deletionPending || service.subscriptionStatus !== "active" ||
        planExpired(service)) throw new BadRequestException("Only active supported Minecraft services can change allocations");
    const node = await this.nodes.get(String(service.nodeId));
    const connection = await this.nodes.checkAgent(String(service.nodeId));
    if (!node.online || node.status !== "active" || node.maintenanceMode || !node.lastHeartbeatAt || Date.now() - node.lastHeartbeatAt.getTime() > 60_000 || !connection.reachable) throw new BadRequestException("Compute node must be reachable and active");
    const pool = this.services.db.collection("allocations");
    const candidate = await pool.findOne({ _id: new Types.ObjectId(allocationId), nodeId: service.nodeId, protocol: "tcp", reserved: { $ne: true }, $or: [{ serviceId: null }, { serviceId: service._id }] });
    if (!candidate || candidate.ip !== node.ip) throw new BadRequestException("Choose a free TCP allocation on this node using its current IP");
    if (candidate.serviceId && !service.replacementAllocationId) throw new BadRequestException("Allocation is already assigned");
    if (await this.services.db.collection("minecraft_aliases").findOne({ $or: [{ serviceId: service._id }, { allocationId: candidate._id }] }))
      throw new BadRequestException("Remove custom Minecraft addresses and wait for DNS cleanup before replacing an allocation");
    const queued = await this.services.findOneAndUpdate({ _id: service._id, status: service.status, subscriptionStatus: "active", deletionPending: { $ne: true }, installationQueuedAt: null }, {
      $set: { status: "installing", installationQueuedAt: new Date(), reinstallationRequested: true, replacementAllocationId: allocationId },
      $push: { activity: { at: new Date(), action: "allocation.replace.queued", ok: true } },
    }, { new: true });
    if (!queued) throw new BadRequestException("Service state changed; refresh and retry");
    await this.audit.log({ actorId: actor.id, action: "services.replaceAllocation", targetType: "service", targetId: id, sensitive: true });
    return { queued: true };
  }

  private async claimReplacementAllocation(service: ServiceDocument) {
    if (!service.replacementAllocationId) throw new BadRequestException("Missing replacement allocation");
    const pool = this.services.db.collection("allocations");
    const target = new Types.ObjectId(service.replacementAllocationId);
    if (await this.services.db.collection("minecraft_aliases").findOne({ $or: [{ serviceId: service._id }, { allocationId: target }] }))
      throw new BadRequestException("Custom DNS cleanup is pending");
    const node = await this.nodes.get(String(service.nodeId));
    const claimed = await pool.updateOne({ _id: target, nodeId: service.nodeId, ip: node.ip, protocol: "tcp", reserved: { $ne: true }, $or: [{ serviceId: null }, { serviceId: service._id }] }, { $set: { serviceId: service._id } });
    if (!claimed.matchedCount) throw new BadRequestException("Replacement allocation is no longer available; choose another allocation and retry");
  }

  private async switchAllocationAfterAbsence(service: ServiceDocument) {
    if (!service.containerAbsentVerified || !service.replacementAllocationId) throw new BadRequestException("Old container absence not verified");
    await this.claimReplacementAllocation(service);
    const pool = this.services.db.collection("allocations");
    const target = new Types.ObjectId(service.replacementAllocationId);
    // A crash between claim and release leaves both ports assigned, never reusable.
    // The persisted replacement marker allows the operation to be resumed.
    await pool.updateMany({ serviceId: service._id, nodeId: service.nodeId, protocol: "tcp", _id: { $ne: target } }, { $unset: { serviceId: "" } });
    service.primaryAllocationId = String(target);
    service.replacementAllocationId = undefined;
    await service.save();
  }

  /** Atomically lease a free Java TCP allocation. Keep the lease on failure for safe retries. */
  private async minecraftAllocation(service: ServiceDocument): Promise<number | undefined> {
    if (service.type !== "minecraft" || !isMinecraftImage(service.dockerImage)) return undefined;
    const pool = this.services.db.collection("allocations");
    const assigned = await pool.findOne({ serviceId: service._id, nodeId: service.nodeId, protocol: "tcp" });
    if (assigned) return Number(assigned.port);
    const candidates = await pool.find({ nodeId: service.nodeId, protocol: "tcp", serviceId: null, reserved: { $ne: true }, port: { $gte: 1024, $lte: 65535 } }).sort({ port: 1 }).limit(200).toArray();
    for (const candidate of candidates) {
      // An old DNS alias can still direct players to this port until cleanup.
      // Keep the allocation out of the available pool until its alias record is removed.
      if (await this.services.db.collection("minecraft_aliases").findOne({ allocationId: candidate._id })) continue;
      const result = await pool.updateOne({ _id: candidate._id, serviceId: null, reserved: { $ne: true } }, { $set: { serviceId: service._id } });
      if (result.modifiedCount === 1) return Number(candidate.port);
    }
    return this.allocations.createMinecraftLease(String(service.nodeId), service._id);
  }

  /** The customer sees only their assigned endpoints and actual agent telemetry. */
  async telemetry(id: string, user: AuthUser) {
    const service = await this.get(id, user, "overview");
    const allocations = await this.services.db.collection("allocations").find({ serviceId: service._id, nodeId: service.nodeId }).toArray();
    let metrics: { running?: boolean; uptimeSeconds?: number; cpu?: string; memory?: string; network?: string; blockIO?: string; diskBytes?: number; ports?: number[] } | null = null;
    if (service.containerId) {
      try {
        const node = await this.nodes.get(service.nodeId.toString());
        metrics = await this.nodes.agentCall(node, `/services/${service._id}/metrics`, undefined, "GET", 12_000);
      } catch { /* Old or offline agent: never invent utilization data. */ }
    }
    const alias=String(service.ownerId)!==user.id && !isStaffRole(user.role) && service.minecraftAliasId && Types.ObjectId.isValid(service.minecraftAliasId) && service.type==="minecraft" ? await this.services.db.collection("minecraft_aliases").findOne({_id:new Types.ObjectId(service.minecraftAliasId),serviceId:service._id,state:"active"}) : null;
    return {
      metrics,
      allocations: allocations.map(a => ({
        // Minecraft customers receive only the advertised DNS alias; the
        // origin address remains in the admin allocation record.
        host: service.type === "minecraft" ? (String(service.ownerId)!==user.id && !isStaffRole(user.role) && alias && String(alias.allocationId)===String(a._id)&&alias?.target===a.hostname&&alias?.port===a.port?alias.hostname:a.hostname && !/^[0-9.]+$/.test(a.hostname) && !a.hostname.includes(":") ? a.hostname : null) : (a.hostname || a.ip),
        ...(service.type === "minecraft" ? {} : { ip: a.ip }),
        port: a.port,
        protocol: a.protocol,
        published: a.protocol === "tcp" && Array.isArray(metrics?.ports) && metrics.ports.includes(a.port),
      })),
    };
  }

  private async installExisting(service: ServiceDocument, node: Awaited<ReturnType<NodesService["get"]>>, versionProbe: string, expectedVersion: string) {
    const environment = Object.fromEntries(service.envVars ?? new Map<string, string>());
    if(service.type==="minecraft"&&isMinecraftImage(service.dockerImage)&&!environment.ICON&&process.env.PANEL_DOMAIN){
      environment.ICON="https://"+env.panelDomain+"/minecraft-server-icon.png";
      environment.OVERRIDE_ICON="false";
    }
    // Fire install to the node agent; agent confirms with real container state.
    try {
      const hostPort = await this.minecraftAllocation(service);
      if (hostPort !== undefined) {
        const capabilities = await this.nodes.agentCall(node, `/services/${service._id}/capabilities`, undefined, "GET").catch(() => null);
        if (capabilities?.minecraftPortPublishing !== true) throw new BadRequestException("Update the compute node agent before installing a server with an allocation");
        environment.SERVER_PORT = "25565";
      }
      const installed = await this.nodes.agentCall(node, `/services/${service._id!.toString()}/install`, {
        dockerImage: service.dockerImage,
        cpuPercent: service.cpuPercent,
        ramMb: service.ramMb,
        diskGb: service.diskGb,
        startupCommand: service.startupCommand ?? [],
        env: environment,
        versionProbe: versionProbe ?? "",
        expectedVersion: expectedVersion ?? "",
        hostPort,
      }, "POST", installationRequestTimeout(service.dockerImage, versionProbe)) as { status?: string; containerId?: string; installedImage?: string; running?: boolean; environmentVerified?: boolean; versionVerified?: boolean; publishedPort?: number };
      if ((hostPort !== undefined && installed.publishedPort !== hostPort) || installed.status !== "online" || installed.running !== true || installed.installedImage !== service.dockerImage || !installed.containerId || (versionProbe && installed.versionVerified !== true) || (Object.keys(environment).length > 0 && installed.environmentVerified !== true)) {
        throw new BadRequestException("Node Agent did not verify the newly installed container");
      }
      service.containerId = installed.containerId;
      service.containerAbsentVerified = false;
      service.status = "online";
      service.activity.push({ at: new Date(), action: "install", ok: true, detail: "container=" + installed.containerId });
    } catch (err) {
      service.status = "error";
      // A timeout may have created a container. Fail closed unless the agent
      // can verify absence after the lifecycle operation has finished.
      const presence = await this.nodes.agentCall(node, `/services/${service._id}/presence`, undefined, "GET").catch(() => null);
      service.containerAbsentVerified = presence?.absent === true;
      service.activity.push({
        at: new Date(),
        action: "install",
        ok: false,
        detail: installationFailure(err),
      });
    }
    await service.save();

  }

  /** Retry only failed first installations; never overwrite a confirmed workload. */
  async retryInstall(id: string, actor: AuthUser, background = false) {
    if (!["owner", "admin"].includes(actor.role)) throw new ForbiddenException("Only administrators can retry installation");
    const service = await this.get(id, actor);
    if (service.replacementAllocationId || service.installationQueuedAt || service.deletionPending || service.status !== "error" || service.containerId || service.subscriptionStatus !== "active" || planExpired(service)) throw new BadRequestException("Only active failed first installations without a confirmed container can be retried");
    const node = await this.nodes.get(service.nodeId.toString());
    if (!node.online || node.status !== "active" || node.maintenanceMode || !node.lastHeartbeatAt || Date.now() - node.lastHeartbeatAt.getTime() > 60_000) throw new BadRequestException("Reconnect the compute node before retrying");
    const versionProbe = service.versionProbe ?? (service.type === "minecraft" && (service.dockerImage.startsWith("itzg/minecraft-server:") || service.dockerImage.startsWith("itzg/minecraft-server@")) ? "minecraft-log" : "");
    const expectedVersion = service.expectedVersion ?? (versionProbe === "minecraft-log" ? service.softwareVersion ?? "" : "");
    if (service.software && !service.versionProbe && versionProbe !== "minecraft-log") throw new BadRequestException("Legacy catalog installation lacks verification settings; use normal deletion and assign the published version again");
    if (versionProbe && !expectedVersion) throw new BadRequestException("Installation verification settings are missing; assign the published software again");
    let runtimeImage = service.dockerImage;
    const environment = Object.fromEntries(service.envVars ?? new Map<string, string>());
    if (versionProbe === "minecraft-log" && isMinecraftImage(runtimeImage)) {
      runtimeImage = await minecraftRuntime(expectedVersion, environment.TYPE ?? "VANILLA", environment);
      applyMinecraftMemory(environment, service.ramMb);
    }
    const presence = await this.nodes.agentCall(node, `/services/${service._id}/presence`, undefined, "GET").catch(() => null);
    if (presence?.absent !== true) throw new BadRequestException("Cannot verify the failed service has no container. Update the node agent or delete the service safely before retrying.");
    const [ram,disk] = await Promise.all([this.allocatedRam(service.nodeId.toString(), id),this.allocatedDisk(service.nodeId.toString(), id)]);
    if (ram + service.ramMb > node.ramTotalMb || disk + service.diskGb > node.diskTotalGb) throw new BadRequestException("Insufficient node RAM or disk capacity to retry installation");
    const locked = await this.services.findOneAndUpdate({ _id: service._id, status: "error", containerId: null, subscriptionStatus: "active", deletionPending: { $ne: true }, installationQueuedAt: null }, { $set: { status: "installing", containerAbsentVerified: false, dockerImage: runtimeImage, envVars: environment, versionProbe, expectedVersion, ...(background ? { installationQueuedAt: new Date() } : {}) } }, { new: true });
    if (!locked) throw new BadRequestException("Service state changed; refresh before retrying");
    if (!background) await this.installExisting(locked, node, versionProbe, expectedVersion);
    await this.audit.log({ actorId: actor.id, action: "services.retryInstall", targetType: "service", targetId: id, sensitive: true });
    return locked;
  }

  /** Start / stop / restart / reinstall with state validation and real node confirmation. */
  async power(id: string, action: PowerAction, actor: AuthUser, autoRecovery=false) {
    const service = await this.get(id, actor, action==="reinstall"?"reinstall":"power");
    if(autoRecovery&&(action!=="start"||service.status!=="online"||!service.crashProtectionEnabled))throw new BadRequestException("Automatic recovery is no longer eligible");
    if (service.installationQueuedAt || service.replacementAllocationId) throw new BadRequestException("Service installation or allocation replacement is pending; administrator must retry the replacement");
    if (planExpired(service)) {
      throw new ForbiddenException("Service allocation has expired");
    }
    if (service.subscriptionStatus !== "active") {
      throw new ForbiddenException("Service is not active");
    }
    if (service.status === "suspended" && isStaffRole(actor.role) === false) {
      throw new ForbiddenException("Service is suspended");
    }
    const node = await this.nodes.get((service.nodeId as Types.ObjectId).toString());
    const observed = serviceRuntimeStatus(service, node);
    const transitionStatus = ["online", "offline"].includes(service.status)
      ? observed === "offline" ? "offline" : ["healthy","running","running-unverified","unhealthy"].includes(observed) ? "online" : service.status
      : service.status;
    if (!canTransition(transitionStatus, action)) {
      throw new BadRequestException(`Cannot ${action} a service that is ${transitionStatus}`);
    }
    const before = service.status;
    if (action === "reinstall" && service.type === "minecraft") {
      if (!isMinecraftImage(service.dockerImage)) throw new BadRequestException("Data-preserving reinstall requires a supported Minecraft image");
      const queued = await this.services.findOneAndUpdate({
        _id: service._id, status: before, subscriptionStatus: "active", deletionPending: {$ne:true}, installationQueuedAt:null,
      }, {$set:{status:"installing",installationQueuedAt:new Date(),reinstallationRequested:true,containerAbsentVerified:false},$push:{activity:{at:new Date(),action:"reinstall.queued",ok:true}}}, {new:true});
      if (!queued) throw new BadRequestException("Service state changed; refresh before retrying");
      await this.audit.log({actorId:actor.id,action:"services.reinstall",targetType:"service",targetId:id,sensitive:true});
      return queued;
    }
    const nextStatus =
      action === "start" ? "starting" : action === "stop" ? "stopping" : action === "restart" ? "restarting" : "installing";
    const locked = await this.services.updateOne({_id:service._id,status:before,subscriptionStatus:"active",recycledAt:null,deletionPending:{$ne:true},...(autoRecovery?{crashProtectionEnabled:true}:{} )},{$set:{status:nextStatus,containerAbsentVerified:false}});
    if (!locked.modifiedCount) throw new BadRequestException("Service state changed or deletion pending");
    service.status = nextStatus;
    service.containerAbsentVerified = false;
    service.activity.push({ at: new Date(), action, ok: true });
    await service.save();
    try {
      const result = await this.nodes.agentCall(node, `/services/${service._id}/${action}`);
      // Real confirmation replaces the optimistic state.
      service.status = (result?.status as ServiceStatus) ?? (action === "start" ? "online" : action === "stop" ? "offline" : service.status);
      service.activity.push({ at: new Date(), action: `${action}.confirmed`, ok: true });
    } catch (err) {
      service.status = before;
      service.activity.push({ at: new Date(), action: `${action}.failed`, ok: false, detail: (err as Error).message });
      await service.save();
      throw new BadRequestException(`Node did not confirm the ${action} operation`);
    }
    await service.save();
    await this.audit.log({
      actorId: actor.id,
      action: `services.${action}`,
      targetType: "service",
      targetId: id,
      sensitive: action === "reinstall",
    });
    return service;
  }

  /** Serialize a stopped-server plugin update against normal power actions. */
  async withStoppedFileUpdate<T>(id:string,actor:AuthUser,operation:(service:ServiceDocument,node:Awaited<ReturnType<NodesService["get"]>>)=>Promise<T>):Promise<T>{
    const service=await this.get(id,actor,"plugins");
    if(service.type!=="minecraft"||service.status!=="offline"||service.deletionPending||service.installationQueuedAt||service.subscriptionStatus!=="active"||planExpired(service))throw new BadRequestException("Stop the active Minecraft server before updating plugins");
    const node=await this.nodes.get(String(service.nodeId));
    if(!node.online||node.status!=="active"||node.maintenanceMode||!node.lastHeartbeatAt||Date.now()-new Date(node.lastHeartbeatAt).getTime()>60000)throw new BadRequestException("Compute node unavailable");
    const locked=await this.services.updateOne({_id:service._id,status:"offline",nodeId:service.nodeId,deletionPending:{$ne:true},installationQueuedAt:null,subscriptionStatus:"active"},{$set:{status:"updating"}});
    if(!locked.modifiedCount)throw new BadRequestException("Service state changed");
    try{
      const metric=await this.nodes.agentCall(node,`/services/${service._id}/metrics`,undefined,"GET",10000);
      if(metric?.running!==false)throw new BadRequestException("Node did not verify that the container is stopped");
      return await operation(service,node);
    }finally{await this.services.updateOne({_id:service._id,status:"updating",nodeId:service.nodeId},{$set:{status:"offline"}});}
  }

  /** Owner-only reassignment controls which customer can access this service. */
  async assignOwner(id: string, ownerId: string, actor: AuthUser) {
    if (!Types.ObjectId.isValid(ownerId)) throw new BadRequestException("Invalid customer ID");
    const [service, customer] = await Promise.all([this.services.findById(id), this.users.findById(ownerId)]);
    if (!service) throw new NotFoundException("Service not found");
    if (!customer || customer.role !== "customer" || customer.suspended || customer.deletedAt) throw new BadRequestException("Choose an active customer account");
    if(String(service.ownerId)!==ownerId) service.delegates=[];
    service.ownerId = new Types.ObjectId(ownerId);
    await service.save();
    await this.audit.log({ actorId: actor.id, action: "services.assignOwner", targetType: "service", targetId: id, detail: `Access assigned to user ${ownerId}`, sensitive: true });
    return service;
  }

  /** Time-limited allocations are validated server-side, not only in the UI. */
  async setExpiry(id: string, days: number | null | undefined, actor: AuthUser) {
    if (days !== null && (!Number.isInteger(days) || days === undefined || days < 1 || days > 3650)) {
      throw new BadRequestException("Duration must be 1–3650 days, or null for unlimited");
    }
    return this.savePlanExpiry(id, actor, days === null ? null : dailyExpiry(days!));
  }

  async setPlanMonths(id: string, months: number | null, actor: AuthUser) {
    return this.savePlanExpiry(id, actor, months === null ? null : monthlyExpiry(months));
  }

  private async savePlanExpiry(id: string, actor: AuthUser, expiry: Date | null, extend = false) {
    if (!["owner","admin"].includes(actor.role)) throw new ForbiddenException("Only administrators can change service plans");
    const initial=await this.get(id,actor);
    if(initial.deletionPending)throw new BadRequestException("Deletion has begun; this service cannot be renewed");
    if(initial.recycledAt)throw new BadRequestException("Restore from the recycle bin before renewing");
    return this.nodes.withPlanClock(String(initial.nodeId),async node=>{
      const now=Date.now();
      const outage=await this.nodes.pauseNodePlans(node,now);
      const service=await this.get(id,actor);
      if(String(service.nodeId)!==String(node._id))throw new BadRequestException("Service node changed. Refresh and try again.");
      if(service.deletionPending)throw new BadRequestException("Deletion has begun; this service cannot be renewed");
      if(service.subscriptionStatus==="expired" && service.expiryGraceUntil && !service.retentionStopVerifiedAt)throw new BadRequestException("Wait for verified expiry stop before renewing");
      if(service.recycledAt || service.retentionStopLeaseUntil && service.retentionStopLeaseUntil.getTime()>now)throw new BadRequestException("Retention operation pending; wait for verified stop or restore from the recycle bin");
      if(extend&&!service.expiresAt)throw new BadRequestException("Unlimited plans do not need renewal");
      const next=planDeadline(service,expiry,extend,now,PLAN_MONTH_MS,outage);
      const update={$set:{
        ...(next.expiry?{expiresAt:next.expiry}:{}),
        ...(next.pausedAt?{expiryPausedAt:next.pausedAt}:{}),
        ...(service.subscriptionStatus==="expired"?{subscriptionStatus:"suspended"}:{}),
      },$unset:{...(!next.expiry?{expiresAt:""}:{}),...(!next.pausedAt?{expiryPausedAt:""}:{}),...(service.subscriptionStatus==="expired"?{expiryGraceUntil:"",retentionStopLeaseUntil:"",retentionStopVerifiedAt:"",retentionError:""}:{})}};
      const updated=await this.services.findOneAndUpdate({
        _id:service._id,nodeId:service.nodeId,deletionPending:{$ne:true},expiresAt:service.expiresAt??null,
        expiryPausedAt:service.expiryPausedAt??null,subscriptionStatus:service.subscriptionStatus,recycledAt:null,$or:[{retentionStopLeaseUntil:null},{retentionStopLeaseUntil:{$lte:new Date(now)}}],
      },update,{new:true});
      if(!updated)throw new BadRequestException("The plan changed or deletion started. Refresh and try again.");
      await this.audit.log({actorId:actor.id,action:extend?"services.planExtended":"services.expiry",targetType:"service",targetId:id,sensitive:true,detail:next.expiry?.toISOString()??"Unlimited"});
      return updated;
    });
  }

  async extendPlan(id: string, actor: AuthUser) {
    return this.savePlanExpiry(id, actor, null, true);
  }

  async suspend(id: string, actor: AuthUser) {
    const service = await this.get(id, actor);
    if (service.installationQueuedAt || service.deletionPending || ["installing","updating","starting","stopping","restarting"].includes(service.status)) throw new BadRequestException("Service operation or deletion pending");
    if (service.subscriptionStatus === "suspended") return service;
    if (service.subscriptionStatus === "expired") throw new BadRequestException("Extend the expiry before suspending or restoring the service");
    // Do not claim suspension until the node confirms the container stopped.
    if (service.containerId && service.status !== "offline" && service.status !== "suspended") {
      const node = await this.nodes.get(service.nodeId.toString());
      await this.nodes.agentCall(node, `/services/${service._id}/stop`);
    }
    service.status = "suspended";
    service.subscriptionStatus = "suspended";
    await service.save();
    await this.audit.log({ actorId: actor.id, action: "services.suspend", targetType: "service", targetId: id, sensitive: true });
    return service;
  }

  async unsuspend(id: string, actor: AuthUser) {
    const service = await this.get(id, actor);
    if (service.deletionPending || service.recycledAt || service.retentionStopLeaseUntil && service.retentionStopLeaseUntil.getTime()>Date.now()) throw new BadRequestException("Service deletion or recycle operation pending");
    if (planExpired(service)) throw new BadRequestException("Extend the expiry date before unsuspending");
    if (service.subscriptionStatus !== "suspended") throw new BadRequestException("Service is not suspended");
    const updated=await this.services.findOneAndUpdate({_id:service._id,subscriptionStatus:"suspended",recycledAt:null,deletionPending:{$ne:true},$or:[{retentionStopLeaseUntil:null},{retentionStopLeaseUntil:{$lte:new Date()}}]},{$set:{subscriptionStatus:"active",status:"offline"}},{new:true});
    if(!updated)throw new BadRequestException("Service status changed; retry");
    await this.audit.log({ actorId: actor.id, action: "services.unsuspend", targetType: "service", targetId: id, sensitive: true });
    return updated;
  }

  /** Queue an explicit deletion request, independently of browser/proxy timeouts. */
  async remove(id: string, actor: AuthUser) {
    if (!["owner", "admin"].includes(actor.role)) throw new ForbiddenException("Only administrators can delete services");
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException("Invalid service ID");
    const service = await this.services.findById(id);
    if (!service) return { deleted: true, dataRetained: true };
    if(service.migrationTargetId||service.migrationSourceNodeId)throw new BadRequestException("Cancel or finalize migration before deleting");
    const now = new Date();
    const busy: ServiceStatus[] = ["installing", "updating", "starting", "stopping", "restarting"];
    if (service.installationQueuedAt || busy.includes(service.status)) throw new BadRequestException("A service operation is in progress. Wait for it to complete before deleting.");
    if(service.recycledAt && !service.retentionStopVerifiedAt)throw new BadRequestException("Wait for verified stop before permanently deleting the recycle-bin record");
    // A duplicate click must not reset an active lease or its retry counter.
    const locked = await this.services.findOneAndUpdate({
      _id: service._id, status: { $nin: busy },recycledAt:service.recycledAt??null,migrationTargetId:null,
      $or: [{ deletionLeaseUntil: null }, { deletionLeaseUntil: { $lte: now } }],
    }, { $set: {
      deletionPending: true, deletionRequestedAt: now, deletionRequestedBy: actor.id,
      deletionNextAttemptAt: now, deletionAttempts: 0,
    }, $unset: { deletionLeaseUntil: "", deletionError: "" } }, { new: true });
    if (!locked) {
      const current = await this.services.findById(id);
      if (!current) return { deleted: true, dataRetained: true };
      if (current.deletionPending) return { deleted: false, queued: true, status: "deleting" };
      throw new BadRequestException("Service state changed; refresh before deleting");
    }
    await this.audit.log({ actorId: actor.id, action: "services.deleteRequested", targetType: "service", targetId: id, sensitive: true });
    void this.runDeletionQueue();
    return { deleted: false, queued: true, status: "queued" };
  }

  /** Durable, bounded retry queue. Old pending records are only queued by a new explicit click. */
  async runDeletionQueue() {
    if (this.processingDeletion) return;
    this.processingDeletion = true;
    try {
      const now = new Date();
      const lease = new Date(now.getTime() + 180_000);
      const row = await this.services.findOneAndUpdate({
        deletionPending: true, deletionRequestedAt: { $exists: true },
        deletionNextAttemptAt: { $lte: now },
        $or: [{ deletionLeaseUntil: null }, { deletionLeaseUntil: { $lte: now } }],
        status: { $nin: ["installing", "updating", "starting", "stopping", "restarting"] },
      }, { $set: { deletionLeaseUntil: lease }, $inc: { deletionAttempts: 1 }, $unset: { deletionError: "" } },
      { new: true, sort: { deletionNextAttemptAt: 1 } });
      if (!row) return;
      const guard = { _id: row._id, deletionPending: true, deletionLeaseUntil: lease };
      let dnsCleanupPending = false;
      try {
        if (!row.deletionVerifiedAt) {
          await this.verifyRemoteDeletion(row);
          const verified = await this.services.updateOne(guard, { $set: { deletionVerifiedAt: new Date(), containerAbsentVerified: true } });
          if (!verified.matchedCount) return;
        }
        // Idempotent finalization: a crash after remote cleanup or allocation
        // release is recoverable, without requiring the remote node again.
        const stillOwned = await this.services.exists(guard);
        if (!stillOwned) return;
        if (row.type === "minecraft") {
          dnsCleanupPending = true;
          if (!await this.minecraftAliases.removeForService(String(row._id))) {
            throw new BadRequestException("Minecraft DNS removal pending. Cloudflare cleanup will retry before releasing this service or its allocations.");
          }
          dnsCleanupPending = false;
          if (!await this.services.exists(guard)) return;
        }
        await this.services.db.collection("allocations").updateMany({ serviceId: row._id }, { $unset: { serviceId: "" } });
        const removed = await this.services.deleteOne(guard);
        if (removed.deletedCount) await this.audit.log({ actorId: row.deletionRequestedBy, action: "services.delete", targetType: "service", targetId: row._id.toString(), sensitive: true, detail: row.deletionReason === "expiry" ? "Expired plan: container absence verified; service data retained on node" : "Container absence verified; service data retained" });
      } catch (error) {
        const message = error instanceof BadRequestException ? error.message : "Panel database cleanup failed; retry deletion.";
        const retry = dnsCleanupPending || row.deletionReason === "expiry" || (row.deletionAttempts ?? 1) < 3;
        await this.services.updateOne(guard, {
          $set: { deletionError: message, ...(retry ? { deletionNextAttemptAt: new Date(Date.now() + Math.min(15 * 60_000, 15_000 * (row.deletionAttempts ?? 1))) } : {}) },
          $unset: { deletionLeaseUntil: "", ...(!retry ? { deletionNextAttemptAt: "" } : {}) },
        });
        await this.audit.log({ actorId: row.deletionRequestedBy, action: "services.deleteFailed", targetType: "service", targetId: row._id.toString(), detail: message, sensitive: true });
      }
    } catch {
      // Do not log credentials or raw node responses. A persisted lease expires.
      console.error("Service deletion queue could not complete; retry scheduled jobs.");
    } finally { this.processingDeletion = false; }
  }

  private async verifyRemoteDeletion(service: ServiceDocument) {
    const node = await this.nodes.get(service.nodeId.toString()).catch(error => {
      if (error instanceof NotFoundException) throw new BadRequestException("Compute node is missing. Owner recovery requires independent verification that all service containers are absent.");
      throw error;
    });
    if (node.status === "retired") throw new BadRequestException("Compute node is retired. Verify containers on the host before using owner recovery.");
    const probe = await this.nodes.checkAgent(service.nodeId.toString());
    if (!probe.reachable) throw new BadRequestException(probe.note);
    const path = `/services/${service._id}`;
    let error: unknown;
    try {
      const result = await this.nodes.agentCall(node, path + "/delete", {}, "POST", 90_000);
      if (result?.status === "deleted" && result?.dataRetained === true && result?.absenceVerified === true) return;
      error = new Error("Unconfirmed response");
    } catch (err) { error = err; }
    // If a response was lost after successful removal, check the independently
    // authenticated presence endpoint. It shares the agent's lifecycle lock.
    try {
      const presence = await this.nodes.agentCall(node, path + "/presence", undefined, "GET", 10_000);
      if (presence?.absent === true) return;
    } catch { /* Retain the record when presence is unknown. */ }
    if (axios.isAxiosError(error)) {
      const status = error.response?.status;
      if (status === 401 || status === 403) throw new BadRequestException("Node rejected its agent credentials. Reconnect or re-enroll the node before retrying.");
      if (status === 409) throw new BadRequestException("An operation is still running on the compute node. Retry after it finishes.");
      if (status === 404 || status === 405) throw new BadRequestException("Compute agent does not support verified deletion. Upgrade the agent on this node.");
      if (status === 502 || status === 503) throw new BadRequestException("Docker could not verify or remove the service containers. Check Docker and the node agent logs.");
      if (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT") throw new BadRequestException("Node deletion timed out; container absence has not yet been verified.");
      if (!error.response) throw new BadRequestException("Unable to reach the compute agent on TCP 7443. Check the node address, firewall and agent status.");
    }
    throw new BadRequestException("Node did not confirm container removal. Upgrade the compute agent and retry.");
  }

  /** Owner-attested recovery only: never claims remote deletion or erases host data. */
  async removeOrphan(id: string, actor: AuthUser, confirmedId: string, verifiedAbsent: boolean) {
    if (actor.role !== "owner") throw new ForbiddenException("Only the owner can remove orphaned records");
    if (confirmedId !== id || verifiedAbsent !== true) throw new BadRequestException("Verify the container is absent on the host and confirm the exact service ID");
    const service = await this.get(id, actor);
    if (service.migrationSourceNodeId||service.installationQueuedAt || !["error", "suspended", "offline"].includes(service.status)) throw new BadRequestException("Only stopped, suspended or failed service records qualify");
    const node = await this.nodes.get(service.nodeId.toString()).catch(error => { if (error instanceof NotFoundException) return null; throw error; });
    if (node && node.status !== "retired" && node.online && node.lastHeartbeatAt && Date.now() - node.lastHeartbeatAt.getTime() <= 60_000) throw new BadRequestException("Node is reachable; use normal deletion");
    const recoveryLease = new Date(Date.now() + 180_000);
    const claimed = await this.services.updateOne({
      _id: service._id, status: { $in: ["error", "suspended", "offline"] },
      $or: [{ deletionLeaseUntil: null }, { deletionLeaseUntil: { $lte: new Date() } }],
    }, { $set: { deletionPending: true, deletionLeaseUntil: recoveryLease }, $unset: { deletionNextAttemptAt: "" } });
    if (!claimed.matchedCount) throw new BadRequestException("Deletion is in progress; retry recovery later.");
    const guard = { _id: service._id, deletionPending: true, deletionLeaseUntil: recoveryLease };
    try {
      if (service.type === "minecraft" && !await this.minecraftAliases.removeForService(String(service._id))) {
        throw new BadRequestException("Minecraft DNS removal pending. Retry recovery after Cloudflare cleanup completes.");
      }
      await this.services.db.collection("allocations").updateMany({ serviceId: service._id }, { $unset: { serviceId: "" } });
      await this.services.deleteOne(guard);
    } catch (error) {
      const message = error instanceof BadRequestException ? error.message : "Owner recovery database cleanup failed; retry recovery.";
      await this.services.updateOne(guard, { $set: { deletionError: message }, $unset: { deletionLeaseUntil: "" } });
      throw new BadRequestException(message);
    }
    await this.audit.log({ actorId: actor.id, action: "services.orphanRecordRemoved", targetType: "service", targetId: id, sensitive: true, detail: "Owner attested container absence; no remote cleanup performed" });
    return { deleted: true, remoteCleanupVerified: false, dataRetained: true };
  }

  /** Move a service into the recoverable bin without freeing its allocations. */
  async recycle(id:string,actor:AuthUser) {
    if(!["owner","admin"].includes(actor.role))throw new ForbiddenException("Only administrators can recycle services");
    const service=await this.get(id,actor);
    if(service.recycledAt)return service;
    const row=await this.services.findOneAndUpdate({_id:service._id, recycledAt:null, subscriptionStatus:service.subscriptionStatus,deletionPending:{$ne:true},installationQueuedAt:null,replacementAllocationId:null,status:{$in:["online","offline","suspended","error"]},$or:[{retentionStopLeaseUntil:null},{retentionStopLeaseUntil:{$lte:new Date()}}]},{$set:{recycledAt:new Date(),recycledBy:actor.id,subscriptionStatus:service.subscriptionStatus==="expired"?"expired":"suspended"},$unset:{retentionStopVerifiedAt:"",retentionError:""}},{new:true});
    if(!row)throw new BadRequestException("Service is busy; wait before recycling it");
    await this.audit.log({actorId:actor.id,action:"services.recycle",targetType:"service",targetId:id,sensitive:true});
    // The durable retention sweep retries if the node is offline.
    return row;
  }

  async restoreRecycled(id:string,actor:AuthUser) {
    if(!["owner","admin"].includes(actor.role))throw new ForbiddenException("Only administrators can restore services");
    if(!Types.ObjectId.isValid(id))throw new BadRequestException("Invalid service ID");
    const row=await this.services.findOneAndUpdate({_id:id,recycledAt:{$type:"date"},retentionStopVerifiedAt:{$type:"date"},deletionPending:{$ne:true},$or:[{retentionStopLeaseUntil:null},{retentionStopLeaseUntil:{$lte:new Date()}}]},{$set:{status:"suspended",subscriptionStatus:"suspended"},$unset:{recycledAt:"",recycledBy:"",expiryGraceUntil:"",retentionStopVerifiedAt:"",retentionError:"",retentionStopLeaseUntil:""}},{new:true});
    if(!row)throw new BadRequestException("Service is not restorable yet; verify that it has stopped and is not being deleted");
    await this.audit.log({actorId:actor.id,action:"services.recycle.restore",targetType:"service",targetId:id,sensitive:true});
    return row;
  }

  /** Hold newly expired plans for seven days. The customer can renew before
   * the grace period ends. No allocations or data are deleted on expiry. */
  async expireSweep(): Promise<number> {
    const now = new Date();
    const filter = { expiresAt: { $lte: now }, expiryPausedAt:null, subscriptionStatus: { $in: ["active","suspended"] as Service["subscriptionStatus"][] },
      recycledAt:null,migrationTargetId:null,installationQueuedAt:null, deletionPending:{$ne:true},
      status:{$nin:["installing","updating","starting","stopping","restarting"] as ServiceStatus[]} };
    const expired = await this.services.find(filter).limit(100);
    let claimed=0;
    for(const service of expired){
      const row=await this.nodes.withPlanClock(String(service.nodeId),async node=>{
        const outage=nodeOutageAt(node);
        if(outage)await this.nodes.pauseNodePlans(node);
        const deadline=outage&&outage<now?outage:now;
        return this.services.findOneAndUpdate({...filter,expiresAt:{$lte:deadline},_id:service._id,nodeId:service.nodeId},{$set:{subscriptionStatus:"expired",expiryGraceUntil:new Date(now.getTime()+EXPIRY_GRACE_MS)},$unset:{retentionStopVerifiedAt:"",retentionError:""}},{new:true});
      }).catch(error=>{if(error instanceof NotFoundException)return null;throw error;});
      if(!row)continue;
      claimed++;
      await this.audit.log({action:"services.expiryGrace",targetType:"service",targetId:String(row._id),sensitive:true,detail:"Plan expired; seven-day recovery grace period started"});
    }
    return claimed;
  }

  /** Verify remote stop before claiming suspension. A failed or offline node
   * leaves a persistent retryable record, never a falsely stopped service. */
  async retentionSweep(){
    const now=new Date(),lease=new Date(now.getTime()+RETENTION_LEASE_MS);
    const row=await this.services.findOneAndUpdate({
      deletionPending:{$ne:true},installationQueuedAt:null,retentionStopVerifiedAt:null,
      status:{$in:["online","offline","suspended","error"]},
      $and:[{$or:[{recycledAt:{$type:"date"}},{subscriptionStatus:"expired",expiryGraceUntil:{$type:"date"}}]},{$or:[{retentionStopLeaseUntil:null},{retentionStopLeaseUntil:{$lte:now}}]}],
    },{$set:{retentionStopLeaseUntil:lease}},{new:true,sort:{retentionStopLeaseUntil:1}});
    if(row){
      const guard={_id:row._id,retentionStopLeaseUntil:lease};
      try{
        const node=await this.nodes.get(String(row.nodeId));
        if(nodeOutageAt(node))throw Error("Node offline; stop will retry");
        if(row.containerId){
          const result=await this.nodes.agentCall(node,`/services/${row._id}/stop`,{},"POST",60000);
          if(result?.status!=="offline")throw Error("Stop not confirmed");
        }else{
          const result=await this.nodes.agentCall(node,`/services/${row._id}/presence`,undefined,"GET",10000);
          if(result?.absent!==true)throw Error("Container presence unknown; cannot verify stop");
        }
        await this.services.updateOne(guard,{$set:{status:"suspended",retentionStopVerifiedAt:new Date()},$unset:{retentionStopLeaseUntil:"",retentionError:""}});
      }catch{
        // Stagger retries; never mark the service remotely stopped on error.
        await this.services.updateOne(guard,{$set:{retentionError:"Unable to verify stop; retry scheduled",retentionStopLeaseUntil:new Date(Date.now()+RETENTION_LEASE_MS)}});
      }
    }
    // Grace expiration moves the verified-stopped service to the admin bin.
    // Only an explicit permanent-delete request uses the original deletion queue.
    await this.services.updateMany({subscriptionStatus:"expired",expiryGraceUntil:{$lte:now},recycledAt:null,retentionStopVerifiedAt:{$type:"date"},deletionPending:{$ne:true}},{$set:{recycledAt:now,recycledBy:"expiry"}});
  }

  private async migrationRow(id:string,actor:AuthUser){
    if(!["owner","admin"].includes(actor.role))throw new ForbiddenException("Administrator required");
    if(!Types.ObjectId.isValid(id))throw new BadRequestException("Invalid service ID");
    const service=await this.services.findById(id);if(!service)throw new NotFoundException("Service not found");
    return service;
  }
  async beginMigration(id:string,target:unknown,actor:AuthUser){
    const row=await this.migrationRow(id,actor);
    if(typeof target!=="string"||!Types.ObjectId.isValid(target)||target===String(row.nodeId))throw new BadRequestException("Choose a different target node");
    if(row.status!=="suspended"||row.subscriptionStatus!=="suspended"||row.recycledAt||row.deletionPending||row.installationQueuedAt||row.migrationTargetId||row.migrationSourceNodeId||planExpired(row))throw new BadRequestException("Suspend the service and ensure no other operations are pending first");
    if(row.customDomain||row.minecraftAliasId||await this.services.db.collection("minecraft_aliases").findOne({serviceId:row._id}))throw new BadRequestException("Remove custom addresses and wait for DNS cleanup before migration");
    // Backups are currently stored on the service node; never silently strand them.
    if(await this.services.db.collection("backups").findOne({serviceId:row._id,destination:"local"}))throw new BadRequestException("Local backups must be exported and removed from the panel before migration");
    const ranked=await this.nodes.findCapacity(row.ramMb,row.diskGb);
    if(!ranked.some(n=>n.nodeId===target))throw new BadRequestException("Target node is not healthy or lacks free capacity");
    const updated=await this.services.findOneAndUpdate({_id:row._id,nodeId:row.nodeId,status:"suspended",subscriptionStatus:"suspended",migrationTargetId:null,installationQueuedAt:null,deletionPending:{$ne:true},recycledAt:null},{$set:{migrationTargetId:new Types.ObjectId(target),migrationStartedAt:new Date()}},{new:true});
    if(!updated)throw new BadRequestException("Service state changed; retry");
    await this.audit.log({actorId:actor.id,action:"services.migration.begin",targetType:"service",targetId:id,sensitive:true});
    return {sourceNodeId:String(row.nodeId),targetNodeId:target,serviceId:id};
  }
  async migrationStatus(id:string,actor:AuthUser){
    const row=await this.migrationRow(id,actor);
    if(!row.migrationTargetId)return {pending:false,sourceCleanupNodeId:row.migrationSourceNodeId?String(row.migrationSourceNodeId):null};
    return {pending:true,sourceNodeId:String(row.nodeId),targetNodeId:String(row.migrationTargetId),serviceId:id,startedAt:row.migrationStartedAt,busy:!!row.migrationLeaseUntil&&row.migrationLeaseUntil.getTime()>Date.now()};
  }
  async cancelMigration(id:string,actor:AuthUser){
    const row=await this.migrationRow(id,actor);
    const result=await this.services.updateOne({_id:row._id,migrationTargetId:{$type:"objectId"},$or:[{migrationLeaseUntil:null},{migrationLeaseUntil:{$lte:new Date()}}]},{$unset:{migrationTargetId:"",migrationStartedAt:"",migrationLeaseUntil:""}});
    if(!result.modifiedCount)throw new BadRequestException("Migration is not pending or verification is running");
    await this.audit.log({actorId:actor.id,action:"services.migration.cancel",targetType:"service",targetId:id,sensitive:true});
    return {ok:true,note:"Source remains suspended; any manually copied target data is retained."};
  }
  async completeMigration(id:string,actor:AuthUser){
    const row=await this.migrationRow(id,actor);
    if(!row.migrationTargetId)throw new BadRequestException("Migration has not been prepared");
    const targetId=row.migrationTargetId,lease=new Date(Date.now()+10*60_000);
    const claim=await this.services.findOneAndUpdate({_id:row._id,nodeId:row.nodeId,migrationTargetId:targetId,status:"suspended",subscriptionStatus:"suspended",deletionPending:{$ne:true},$or:[{migrationLeaseUntil:null},{migrationLeaseUntil:{$lte:new Date()}}]},{$set:{migrationLeaseUntil:lease}},{new:true});
    if(!claim)throw new BadRequestException("Migration is busy or changed");
    const guard={_id:row._id,nodeId:row.nodeId,migrationTargetId:targetId,migrationLeaseUntil:lease};
    try {
      const [source,target]=await Promise.all([this.nodes.get(String(row.nodeId)),this.nodes.get(String(targetId))]);
      const ranked=await this.nodes.findCapacity(row.ramMb,row.diskGb);
      if(!ranked.some(n=>n.nodeId===String(targetId)))throw new BadRequestException("Target capacity is no longer available");
      const [a,b]=await Promise.all([this.nodes.agentCall(source,`/services/${id}/migration-verify`,{},"POST",260000),this.nodes.agentCall(target,`/services/${id}/migration-verify`,{},"POST",260000)]);
      const manifest=(x:any)=>x&&typeof x.checksum==="string"&&(/^[a-f0-9]{64}$/.test(x.checksum)||x.checksum==="")&&Number.isSafeInteger(x.entries)&&x.entries>=0&&Number.isSafeInteger(x.bytes)&&x.bytes>=0;
      const equal=(x:any,y:any)=>manifest(x)&&manifest(y)&&x.checksum===y.checksum&&x.entries===y.entries&&x.bytes===y.bytes;
      if(a?.stopped!==true||b?.stopped!==true||b?.absent!==true||!a.data?.checksum||!equal(a.data,b.data)||!equal(a.recycle,b.recycle))throw new BadRequestException("Source and target data or recycle-bin manifests differ; no cutover performed");
      // Cut over the panel pointer only after both copies match. Keep source
      // container stopped, source data and all old ports reserved until the
      // destination is installed and the admin explicitly finalizes cleanup.
      if(planExpired(claim))throw new BadRequestException("Plan expired during migration; resolve expiry before switching");
      const switched=await this.services.findOneAndUpdate(guard,{$set:{nodeId:targetId,status:"error",containerAbsentVerified:true,subscriptionStatus:"active",migrationSourceNodeId:row.nodeId},$unset:{containerId:"",primaryAllocationId:"",migrationTargetId:"",migrationStartedAt:"",migrationLeaseUntil:""},$push:{activity:{at:new Date(),action:"migration.cutover",ok:true,detail:"Data manifests verified. Source retained; retry installation on destination."}}},{new:true});
      if(!switched)throw new BadRequestException("Cutover state changed; source data and target copy retained, manual recovery required");
      await this.audit.log({actorId:actor.id,action:"services.migration.cutover",targetType:"service",targetId:id,sensitive:true});
      return {ok:true,note:"Verified copy selected. Retry installation on the destination; original container and ports retained until explicit cleanup."};
    }finally{await this.services.updateOne(guard,{$unset:{migrationLeaseUntil:""}});}
  }
  async finalizeMigration(id:string,actor:AuthUser){
    const row=await this.migrationRow(id,actor);
    if(!row.migrationSourceNodeId||!row.containerId||!["online","offline","suspended"].includes(row.status)||row.deletionPending||row.installationQueuedAt)throw new BadRequestException("Verify the destination installation before finalizing source cleanup");
    const sourceId=row.migrationSourceNodeId,lease=new Date(Date.now()+7*60_000);
    const claim=await this.services.findOneAndUpdate({_id:row._id,migrationSourceNodeId:sourceId,migrationTargetId:null,deletionPending:{$ne:true},$or:[{migrationLeaseUntil:null},{migrationLeaseUntil:{$lte:new Date()}}]},{$set:{migrationLeaseUntil:lease}},{new:true});
    if(!claim)throw new BadRequestException("Source cleanup is already running or changed");
    const guard={_id:row._id,migrationSourceNodeId:sourceId,migrationLeaseUntil:lease};
    try{
      const source=await this.nodes.get(String(sourceId));
      const checked=await this.nodes.agentCall(source,`/services/${id}/migration-verify`,{},"POST",260000);
      if(checked?.stopped!==true)throw new BadRequestException("Original container stop cannot be confirmed");
      const deleted=await this.nodes.agentCall(source,`/services/${id}/delete`,{},"POST",95000);
      if(deleted?.absenceVerified!==true||deleted?.dataRetained!==true)throw new BadRequestException("Source container deletion was not verified");
      await this.services.db.collection("allocations").updateMany({serviceId:row._id,nodeId:sourceId},{$set:{serviceId:null}});
      await this.services.updateOne(guard,{$unset:{migrationSourceNodeId:"",migrationLeaseUntil:""}});
      await this.audit.log({actorId:actor.id,action:"services.migration.finalize",targetType:"service",targetId:id,sensitive:true});
      return {ok:true,note:"Source container and port leases released; source data retained for manual recovery."};
    }finally{await this.services.updateOne(guard,{$unset:{migrationLeaseUntil:""}});}
  }
  async stats() {
    const [total, active, expired, suspended, byStatus, customers] = await Promise.all([
      this.services.countDocuments(),
      this.services.find({ status: { $in: ["online", "offline"] } }).select("_id nodeId type status"),
      this.services.countDocuments({ subscriptionStatus: "expired" }),
      this.services.countDocuments({ status: "suspended" }),
      this.services.aggregate([{ $group: { _id: "$type", count: { $sum: 1 } } }]),
      this.users.aggregate<{count:number}>([
        {$match:{role:"customer",deletedAt:null}},
        {$lookup:{from:"services",localField:"_id",foreignField:"ownerId",pipeline:[{$match:{deletionPending:{$ne:true},subscriptionStatus:{$ne:"expired"},$or:[{expiresAt:null},{expiresAt:{$gt:new Date()}},{expiryPausedAt:{$ne:null},$expr:{$gt:["$expiresAt","$expiryPausedAt"]}}]}},{$limit:1},{$project:{_id:1}}],as:"ownedServices"}},
        {$lookup:{from:"virtual_machines",localField:"_id",foreignField:"ownerId",pipeline:[{$match:{state:"ready"}},{$limit:1},{$project:{_id:1}}],as:"ownedVms"}},
        {$match:{$or:[{"ownedServices.0":{$exists:true}},{"ownedVms.0":{$exists:true}}]}},
        {$count:"count"},
      ]),
    ]);
    const runtime = await this.runtimeViews(active);
    return { total, customerCount: customers[0]?.count ?? 0, active: runtime.filter(row => ["healthy", "running"].includes(row.runtimeStatus)).length, expired, suspended, byType: byStatus };
  }

  private allocatedRam(nodeId: string, excludeId?: string) {
    return this.services
      .aggregate<{ total: number }>([
        { $match: { nodeId: new Types.ObjectId(nodeId), ...(excludeId ? { _id: { $ne: new Types.ObjectId(excludeId) } } : {}), $nor: [{ status: "error", containerId: null, containerAbsentVerified: true }] } },
        { $group: { _id: null, total: { $sum: "$ramMb" } } },
      ])
      .then((r) => (r[0]?.total ?? 0));
  }

  private allocatedDisk(nodeId: string, excludeId?: string) {
    return this.services
      .aggregate<{ total: number }>([
        { $match: { nodeId: new Types.ObjectId(nodeId), ...(excludeId ? { _id: { $ne: new Types.ObjectId(excludeId) } } : {}), $nor: [{ status: "error", containerId: null, containerAbsentVerified: true }] } },
        { $group: { _id: null, total: { $sum: "$diskGb" } } },
      ])
      .then((r) => (r[0]?.total ?? 0));
  }
}

