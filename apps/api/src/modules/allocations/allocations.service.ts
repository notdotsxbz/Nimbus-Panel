import { BadRequestException, ConflictException, Injectable, Logger, OnModuleInit, OnModuleDestroy } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { isIP } from "node:net";
import { createHash } from "node:crypto";
import type { Protocol } from "@nimbus/shared";
import { env } from "../../config/env";
import { AuditService } from "../audit/audit.service";
import { IntegrationsService } from "../integrations/integrations.service";
import { Allocation, AllocationDocument } from "./allocation.schema";

@Injectable()
export class AllocationsService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private syncing = false;
  private readonly logger = new Logger(AllocationsService.name);
  private indexReady?: Promise<void>;
  private indexes() {
    return this.indexReady ??= this.allocations.createIndexes().then(() => undefined).catch(error => {
      this.indexReady = undefined;
      throw error;
    });
  }
  onModuleInit() {
    this.timer = setInterval(() => void this.syncManagedDns(), 60_000);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  constructor(
    @InjectModel(Allocation.name) private readonly allocations: Model<AllocationDocument>,
    private readonly audit: AuditService,
    private readonly integrations: IntegrationsService,
  ) {}

  private normalizeHostname(value?: string): string | undefined {
    if (value === undefined || value === "") return undefined;
    if (typeof value !== "string") throw new BadRequestException("Invalid domain");
    const host = value.trim().toLowerCase().replace(/\.$/, "");
    if (!host) return undefined;
    if (host.length > 253 || isIP(host) || !host.includes(".") || !host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) throw new BadRequestException("Enter a DNS hostname without a scheme or port");
    return host;
  }

  private async validateNode(nodeId: string, ip: string, protocol: Protocol) {
    if (typeof nodeId !== "string" || !/^[a-f0-9]{24}$/i.test(nodeId)) throw new BadRequestException("Select a valid node");
    if (typeof ip !== "string" || !isIP(ip.trim())) throw new BadRequestException("Enter a valid IPv4 or IPv6 address");
    if (protocol !== "tcp" && protocol !== "udp") throw new BadRequestException("Invalid protocol");
    const node = await this.allocations.db.collection("nodes").findOne({ _id: new Types.ObjectId(nodeId), status: { $ne: "retired" } });
    if (!node) throw new BadRequestException("Unknown or retired node");
    return node;
  }

  async list(filter: Record<string, unknown> = {}) {
    return this.allocations.find(filter).populate("serviceId", "name type").populate("nodeId", "name ip").limit(2000);
  }

  private shortNodeHostname(nodeId:string, domain:string) {
    return this.normalizeHostname("n-" + createHash("sha256").update(nodeId.toLowerCase()).digest("hex").slice(0,10) + "." + domain)!;
  }

  private async ensureNodeDns(config: {domain:string; zoneId:string; token:string}, nodeId:string, ip:string, requestedHostname?:string) {
    const hostname = requestedHostname ?? this.shortNodeHostname(nodeId,config.domain);
    if (hostname !== this.normalizeHostname(hostname) || hostname.slice(hostname.indexOf(".")+1) !== config.domain) throw new BadRequestException("Hostname must be inside the selected managed DNS suffix");
    const comment = "nimbus-node:" + nodeId;
    const base = "https://api.cloudflare.com/client/v4/zones/" + encodeURIComponent(config.zoneId) + "/dns_records";
    const request = async (path:string, method = "GET", body?:unknown) => {
      const response = await fetch(base + path, { method, headers: {authorization: "Bearer " + config.token, "content-type":"application/json"}, ...(body ? {body:JSON.stringify(body)} : {}), signal:AbortSignal.timeout(10000) });
      const data = await response.json();
      if (!response.ok || !data.success) throw new BadRequestException("Cloudflare DNS operation failed; verify scoped DNS permissions");
      return data.result;
    };
    const rows = await request("?name.exact=" + encodeURIComponent(hostname) + "&per_page=100");
    if (!Array.isArray(rows) || rows.length > 1 || rows.some(r => r.name !== hostname || r.type !== "A" || r.comment !== comment)) throw new ConflictException("Managed DNS name is already in use; choose another hostname or use an existing manually verified record without managed DNS");
    const record = rows[0];
    if (record?.content === ip && record.proxied === false) return hostname;
    const saved = await request(record ? "/" + encodeURIComponent(record.id) : "", record ? "PATCH" : "POST", {type:"A",name:hostname,content:ip,proxied:false,ttl:60,comment});
    if (saved?.name !== hostname || saved?.type !== "A" || saved?.content !== ip || saved?.comment !== comment || saved?.proxied !== false) throw new BadRequestException("Cloudflare DNS change could not be confirmed");
    return hostname;
  }

  /** Opt-in pool setup. Never steal existing ports or overwrite manually configured DNS. */
  async bulk(nodeId:string, start:number, end:number, managedDns:boolean, actorId:string, domain?:string) {
    if (!/^[a-f0-9]{24}$/i.test(nodeId ?? "") || !Number.isInteger(start) || !Number.isInteger(end) || start < 1024 || end > 65535 || end < start || end-start >= 500) throw new BadRequestException("Choose a node and a range of up to 500 ports");
    const node = await this.allocations.db.collection("nodes").findOne({_id:new Types.ObjectId(nodeId),status:"active"});
    if (!node || isIP(node.ip) !== 4) throw new BadRequestException("Active IPv4 compute node required");
    await this.indexes();
    let hostname: string | undefined = node.gameIngressHostname ? this.normalizeHostname(node.gameIngressHostname) : undefined;
    if (managedDns === true && !hostname) {
      const config = domain ? await this.integrations.minecraftDnsCredentialsFor("node-"+nodeId+"."+this.normalizeHostname(domain)) : await this.integrations.minecraftDnsCredentials();
      if (!config) throw new BadRequestException("Configure Minecraft DNS in Admin Settings first");
      if (!node.online || !node.lastHeartbeatAt || Date.now()-new Date(node.lastHeartbeatAt).getTime()>60000 || node.lastHeartbeat?.publicIpv4 !== node.ip || !["aws-imdsv2","https-egress"].includes(node.lastHeartbeat?.publicIpSource)) throw new BadRequestException("Verify the node's public IP before enabling managed DNS");
      hostname = await this.ensureNodeDns(config,nodeId,node.ip);
    }
    let created=0, skipped=0;
    for (let port=start;port<=end;port++) {
      try {
        const result = await this.allocations.updateOne({nodeId:node._id,port,protocol:"tcp"}, {$setOnInsert:{ip:node.ip,hostname,managedDns:!!hostname&&!node.gameIngressHostname,reserved:false,history:[{at:new Date(),action:"bulk",byUserId:actorId}]}}, {upsert:true});
        if(result.upsertedCount) created++; else skipped++;
      } catch(error) { if ((error as {code?:number}).code===11000) skipped++;else throw error; }
    }
    await this.audit.log({actorId,action:"allocations.bulk",targetId:nodeId,detail:created+" ports created",sensitive:true});
    return {created,skipped,hostname:hostname??null};
  }

  /** Follow verified configured IPv4 changes. For an opt-in AWS pool, the
   * authenticated IMDS observation may update the public IP automatically.
   * Never rewrite the private command endpoint or infer an ingress IP from NAT egress. */
  async syncManagedDns() {
    if(this.syncing)return;
    this.syncing=true;
    try {
      const nodes=this.allocations.db.collection("nodes");
      const managedIds=await this.allocations.distinct("nodeId",{managedDns:true});
      const optedInIds=await nodes.distinct("_id",{autoPublicIpSync:true,status:"active"});
      const nodeIds=[...new Map([...managedIds,...optedInIds].map(id=>[String(id),id])).values()];
      for(const nodeId of nodeIds) {
        try {
          const node=await this.allocations.db.collection("nodes").findOne({_id:nodeId,status:"active",online:true,lastHeartbeatAt:{$gte:new Date(Date.now()-60000)}});
          if(!node || isIP(node.ip)!==4 || isIP(node.lastHeartbeat?.publicIpv4 ?? "")!==4 || !["aws-imdsv2","https-egress"].includes(node.lastHeartbeat?.publicIpSource))continue;
          const observed = node.lastHeartbeat.publicIpv4 as string;
          if(observed !== node.ip) {
            // Do not automatically change a manually configured public address
            // unless this is an AWS instance's own public IPv4 metadata.
            if(node.autoPublicIpSync === false || node.lastHeartbeat.publicIpSource !== "aws-imdsv2")continue;
            // Only auto-update when command access uses a separate private IP.
            let agentHost:string;
            try {agentHost=new URL(node.agentUrl).hostname;} catch {continue;}
            if(!/^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(agentHost) || isIP(agentHost)!==4)continue;
            const changed=await nodes.updateOne({_id:nodeId,ip:node.ip,status:"active",agentUrl:node.agentUrl,autoPublicIpSync:{$ne:false},lastHeartbeatAt:node.lastHeartbeatAt},{$set:{ip:observed}});
            // Unknown/manual hostnames and unrelated DNS must never be rewritten.
            // The managed pool below retries Cloudflare writes independently.
            if(!changed.modifiedCount)continue;
            node.ip=observed;
            this.logger.log("AWS public IPv4 synchronized for node "+String(nodeId));
          }
          const hostnames=await this.allocations.distinct("hostname",{nodeId,managedDns:true});
          for(const hostname of hostnames){
            if(typeof hostname!=="string")continue;
            try{
              const config=await this.integrations.minecraftDnsCredentialsFor(hostname);
              if(!config)continue;
              await this.ensureNodeDns(config,String(nodeId),node.ip,hostname);
              await this.allocations.updateMany({nodeId,managedDns:true,hostname},{$set:{ip:node.ip}});
            }catch{this.logger.warn("Managed DNS reconciliation failed for "+hostname);}
          }
        } catch {this.logger.warn("Managed DNS reconciliation failed for node "+String(nodeId));}
      }
    } catch {this.logger.warn("Managed DNS reconciliation unavailable");}
    finally {this.syncing=false;}
  }

  /** Create exactly one leased TCP port when the existing pool is exhausted.
   * Called only by the service installation worker; the unique node/port
   * index protects concurrent provisioning and existing reservations. */
  async createMinecraftLease(nodeId: string, serviceId: Types.ObjectId): Promise<number> {
    await this.indexes();
    const node = await this.allocations.db.collection("nodes").findOne({
      _id: new Types.ObjectId(nodeId), status: "active", online: true,
      lastHeartbeatAt: { $gte: new Date(Date.now() - 60_000) },
    });
    if (!node || isIP(node.ip) !== 4 || node.lastHeartbeat?.publicIpv4 !== node.ip ||
        !["aws-imdsv2", "https-egress"].includes(node.lastHeartbeat?.publicIpSource))
      throw new BadRequestException("Verify the compute node public IPv4 and heartbeat before automatic allocation");
    const start = env.portRangeStart, end = env.portRangeEnd;
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1024 || end > 65535 || end < start || end - start >= 500)
      throw new BadRequestException("Configure a valid automatic port range of up to 500 ports");
    const assigned = await this.allocations.findOne({ nodeId: node._id, serviceId, protocol: "tcp" });
    if (assigned) return assigned.port;
    const used = await this.allocations.find({ nodeId: node._id, protocol: "tcp", port: { $gte: start, $lte: end } }, "port");
    const taken = new Set(used.map(a => a.port));
    if (taken.size >= end - start + 1) throw new BadRequestException("Automatic Minecraft port range is full");
    let hostname = this.normalizeHostname(node.gameIngressHostname);
    let managedDns = false;
    if (!hostname) {
      const config = await this.integrations.minecraftDnsCredentials();
      if (!config) throw new BadRequestException("Configure Minecraft DNS in Admin Settings or an explicit node game hostname first");
      hostname = await this.ensureNodeDns(config, nodeId, node.ip);
      managedDns = true;
    }
    for (let port = start; port <= end; port++) {
      if (taken.has(port)) continue;
      let row;
      try {
        row = await this.allocations.create({ nodeId: node._id, serviceId, protocol: "tcp", port,
          ip: node.ip, hostname, managedDns, reserved: false,
          history: [{at: new Date(), action: "auto-lease"}] });
      } catch (error) {
        if ((error as {code?: number}).code === 11000) continue;
        throw error;
      }
      await this.audit.log({action:"allocations.auto-lease", targetType:"allocation", targetId:String(row._id), detail:`${hostname}:${port}/tcp`, sensitive:true});
      return port;
    }
    throw new BadRequestException("Automatic Minecraft port range is full");
  }

  /** Automatic allocation inside the configured range with conflict checking. */
  async autoAllocate(nodeId: string, ip: string, protocol: Protocol, actorId: string, hostname?: string) {
    await this.validateNode(nodeId, ip, protocol);
    const used = await this.allocations.find({ nodeId, protocol }, "port");
    const taken = new Set(used.map((a) => a.port));
    for (let port = env.portRangeStart; port <= env.portRangeEnd; port++) {
      if (!taken.has(port)) {
        try { return await this.allocate(nodeId, ip, port, protocol, actorId, hostname); }
        catch (error) { if (!(error instanceof ConflictException)) throw error; }
      }
    }
    throw new ConflictException(`No free ports in range ${env.portRangeStart}–${env.portRangeEnd} on ${ip}`);
  }

  /** Manual allocation with full uniqueness check on (node, ip, port, protocol). */
  async allocate(nodeId: string, ip: string, port: number, protocol: Protocol, actorId: string, hostname?: string, managedDns = false) {
    const node = await this.validateNode(nodeId, ip, protocol);
    await this.indexes();
    ip = ip.trim();
    const alias = this.normalizeHostname(hostname);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new BadRequestException("Port out of range");
    const clash = await this.allocations.findOne({ nodeId, port, protocol });
    if (clash) throw new ConflictException("That node/ip/port/protocol combination is already allocated");
    let managed = false;
    if (managedDns === true && alias) {
      if (isIP(ip)!==4 || node.ip!==ip || node.gameIngressHostname) throw new BadRequestException("Managed DNS requires the node’s direct public IPv4, not an alternate ingress");
      if (!node.online || !node.lastHeartbeatAt || Date.now()-new Date(node.lastHeartbeatAt).getTime()>60000 || node.lastHeartbeat?.publicIpv4 !== ip || !["aws-imdsv2","https-egress"].includes(node.lastHeartbeat?.publicIpSource)) throw new BadRequestException("Verify the node’s public IP before enabling managed DNS");
      const config = await this.integrations.minecraftDnsCredentialsFor(alias);
      if (!config) throw new BadRequestException("Use a configured Minecraft DNS suffix or turn off managed DNS for an external domain");
      if (await this.allocations.exists({hostname:alias,nodeId:{$ne:node._id}})) throw new ConflictException("That hostname is already assigned to a different node");
      await this.ensureNodeDns(config,nodeId,ip,alias);
      managed = true;
    }
    const allocation = await this.allocations.create({
      nodeId: new Types.ObjectId(nodeId),
      ...(managed ? {managedDns:true} : {}),
      ip,
      hostname: alias,
      port,
      protocol,
      history: [{ at: new Date(), action: "allocate", byUserId: actorId }],
    }).catch((error: { code?: number }) => { if (error.code === 11000) throw new ConflictException("Port already allocated"); throw error; });
    await this.audit.log({
      actorId,
      action: "allocations.allocate",
      targetType: "allocation",
      targetId: allocation._id!.toString(),
      detail: `${ip}:${port}/${protocol}`,
      sensitive: true,
    });
    return allocation;
  }

  async edit(id: string, dto: { ip: string; hostname: string }, actorId: string) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException("Invalid allocation ID");
    const current = await this.allocations.findById(id);
    if (!current) throw new BadRequestException("Unknown allocation");
    const node = await this.validateNode(String(current.nodeId), dto.ip, current.protocol);
    const ip = dto.ip.trim();
    if (current.serviceId && ip !== node.ip) throw new BadRequestException("Assigned allocation IP must match the compute node public IP");
    const hostname = this.normalizeHostname(dto.hostname);
    if (current.serviceId && await this.allocations.db.collection("minecraft_aliases").findOne({ allocationId: current._id }) && hostname !== current.hostname)
      throw new ConflictException("Remove customer custom addresses before changing the default domain");
    if (await this.allocations.exists({ _id: { $ne: current._id }, nodeId: current.nodeId, port: current.port, protocol: current.protocol }))
      throw new ConflictException("Another allocation already uses this node port");
    const allocation = await this.allocations.findOneAndUpdate({ _id: current._id, ip: current.ip, hostname: current.hostname ?? null }, {
      $set: { ip, ...(hostname ? { hostname } : {}), ...(current.managedDns && (ip !== current.ip || hostname !== current.hostname) ? {managedDns:false} : {}) },
      ...(!hostname ? { $unset: { hostname: "" } } : {}),
      $push: { history: { at: new Date(), action: "edit", byUserId: actorId } },
    }, { new: true }).catch((error: { code?: number }) => { if (error.code === 11000) throw new ConflictException("Port already allocated"); throw error; });
    if (!allocation) throw new ConflictException("Allocation changed; refresh and retry");
    await this.audit.log({ actorId, action: "allocations.edit", targetType: "allocation", targetId: id, sensitive: true });
    return allocation;
  }

  async setHostname(id: string, hostname: string, actorId: string) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException("Invalid allocation ID");
    const current = await this.allocations.findById(id);
    if (!current) throw new BadRequestException("Unknown allocation");
    return this.edit(id, { ip: current.ip, hostname }, actorId);
  }

  async release(id: string, actorId: string) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException("Invalid allocation ID");
    if (await this.allocations.db.collection("minecraft_aliases").findOne({ allocationId: new Types.ObjectId(id) })) throw new ConflictException("Custom DNS cleanup is pending for this allocation");
    const allocation = await this.allocations.findOneAndDelete({ _id: id, serviceId: null, reserved: { $ne: true } });
    if (!allocation) throw new BadRequestException("Unknown allocation or allocation is in use");
    await this.audit.log({ actorId, action: "allocations.release", targetId: id, sensitive: true });
    return { ok: true };
  }

  /** Change advertised allocation metadata only, including leased ports.
   * Preserve leases, ports, hostnames, and reservations; no Docker/DNS migration.
   * Manual edits opt affected rows out of automatic DNS reconciliation. */
  async bulkEditIp(ids:unknown,value:unknown,actorId:string) {
    if(!Array.isArray(ids)||ids.length<1||ids.length>500||ids.some(id=>typeof id!=="string"||!/^[a-f0-9]{24}$/i.test(id)))throw new BadRequestException("Select 1–500 valid allocation IDs");
    if(typeof value!=="string"||!isIP(value.trim()))throw new BadRequestException("Enter a valid IPv4 or IPv6 address");
    const ip=value.trim(), updated:string[]=[], unchanged:string[]=[], skipped:{id:string;reason:string}[]=[];
    for(const id of new Set<string>(ids.map(id=>id.toLowerCase()))){
      try{
        const row=await this.allocations.findById(id);
        if(!row)throw new BadRequestException("Unknown allocation");
        if(row.ip===ip){unchanged.push(id);continue;}
        // The IP is advertised metadata. A mismatch with the node does not
        // change its bind address; the administrator must configure routing.
        const result=await this.allocations.updateOne({_id:row._id,ip:row.ip,managedDns:row.managedDns??null}, {
          $set:{ip,managedDns:false},
          $push:{history:{at:new Date(),action:"bulk-ip",byUserId:actorId}},
        });
        if(!result.matchedCount)throw new ConflictException("Allocation changed; refresh and retry");
        updated.push(id);
      }catch(error){skipped.push({id,reason:error instanceof BadRequestException||error instanceof ConflictException?error.message:"Could not change allocation IP"});}
    }
    await this.audit.log({actorId,action:"allocations.bulkIp",targetType:"allocation",detail:updated.length+" IP addresses changed; "+skipped.length+" skipped",sensitive:true});
    return {updated,unchanged,skipped};
  }

  async bulkRelease(ids:unknown,actorId:string) {
    if(!Array.isArray(ids)||ids.length<1||ids.length>500||ids.some(id=>typeof id!=="string"||!/^[a-f0-9]{24}$/i.test(id)))throw new BadRequestException("Select 1–500 valid allocation IDs");
    const deleted:string[]=[], skipped:{id:string;reason:string}[]=[];
    for(const id of new Set<string>(ids)){
      try{await this.release(id,actorId);deleted.push(id);}
      catch(error){skipped.push({id,reason:error instanceof BadRequestException||error instanceof ConflictException?error.message:"Could not delete allocation"});}
    }
    return {deleted,skipped};
  }

  async assignToService(id: string, serviceId: string) {
    return this.allocations.findByIdAndUpdate(id, { serviceId }, { new: true });
  }
}



