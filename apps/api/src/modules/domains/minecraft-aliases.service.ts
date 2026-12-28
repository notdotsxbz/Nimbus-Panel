import { planExpired } from "../services/plan-clock";
import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit, OnModuleDestroy } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Resolver } from "node:dns/promises";
import { isIP } from "node:net";
import { createHash } from "node:crypto";
import { IntegrationsService } from "../integrations/integrations.service";
import { MinecraftAlias, MinecraftAliasDocument } from "./minecraft-alias.schema";
import { env } from "../../config/env";

export const CUSTOM_ADDRESS_LIMIT = 1;
/** Short deterministic label: no prefix or exposed MongoDB identifier.
 * Eight base36 characters give ~2.8 trillion possibilities; a bounded
 * deterministic alternate is used only for confirmed hostname conflicts. */
export function automaticMinecraftLabel(serviceId: string, attempt = 0) {
  const digest = createHash("sha256").update("nimbus-minecraft:" + serviceId.toLowerCase() + ":" + attempt).digest();
  return (digest.readUIntBE(0,6) % 36**8).toString(36).padStart(8,"0");
}
export const validDnsHost = (host: unknown): host is string => typeof host === "string" && host.length <= 253 && !isIP(host) && host.includes(".") && host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
export function customMinecraftHostname(label: unknown, base: string) {
  const clean = typeof label === "string" ? label.trim().toLowerCase() : "";
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(clean) || !validDnsHost(base) || /^node-[a-f0-9]{24}$/.test(clean) ||
      ["www","panel","api","admin","mail","smtp","ftp","ns1","ns2","play","autodiscover"].includes(clean)) throw new BadRequestException("Choose an available name using letters, digits and hyphens");
  const host = clean + "." + base;
  if (!validDnsHost(host) || host.length + "_minecraft._tcp.".length > 253 || host === env.panelDomain.toLowerCase()) throw new BadRequestException("That address is reserved");
  return host;
}
type ServiceRow = { _id: Types.ObjectId; ownerId: Types.ObjectId; nodeId: Types.ObjectId; subscriptionStatus?: string; expiresAt?: Date|null; expiryPausedAt?:Date|null; deletionPending?: boolean; minecraftAliasId?: string; replacementAllocationId?: string|null; subdomain?:string; minecraftAddressPending?:boolean; minecraftAddressError?:string; minecraftAddressCheckedAt?:Date|null };
type DnsConfig = { domain: string; zoneId: string; token: string };
type DnsRecord = { id: string; name: string; type: string; content?: string; comment?: string };
const objectId = (id: string) => {
  if (typeof id !== "string" || !/^[a-f0-9]{24}$/i.test(id)) throw new BadRequestException("Invalid ID");
  return new Types.ObjectId(id);
};
const marker = (id: unknown) => "nimbus-minecraft:" + String(id);
const busyLease = () => new Date(Date.now() + 90_000);
function duplicate(error: unknown) { return (error as {code?: number})?.code === 11000; }

@Injectable()
export class MinecraftAliasesService implements OnModuleInit, OnModuleDestroy {
  private indexReady?: Promise<void>;
  private sweepTimer?: ReturnType<typeof setInterval>;
  private sweeping = false;
  constructor(@InjectModel(MinecraftAlias.name) private readonly aliases: Model<MinecraftAliasDocument>, private readonly integrations: IntegrationsService) {}
  private indexes() {
    return this.indexReady ??= this.aliases.createIndexes().then(async () => {
      const indexes=await this.aliases.collection.indexes();
      const legacy=indexes.find(i=>i.name==="ownerId_1_slot_1"&&i.unique===true);
      if(legacy) await this.aliases.collection.dropIndex(legacy.name!).catch(error=>{if(error?.code!==27)throw error;});
    }).catch(err => { this.indexReady = undefined; throw err; });
  }
  onModuleInit() {
    this.sweepTimer = setInterval(() => { void this.sweep().catch(() => {}); }, 60_000);
    this.sweepTimer.unref?.();
  }
  onModuleDestroy() { if (this.sweepTimer) clearInterval(this.sweepTimer); }

  private async ownedService(serviceId: string, ownerId: string) {
    const row = await this.aliases.db.collection<ServiceRow>("services").findOne({ _id: objectId(serviceId), ownerId: objectId(ownerId), type: "minecraft" },
      { projection: { _id: 1, ownerId: 1, nodeId: 1, subscriptionStatus: 1, expiresAt: 1, deletionPending: 1, minecraftAliasId: 1, replacementAllocationId: 1, minecraftAddressPending:1,minecraftAddressError:1 } });
    if (!row) throw new NotFoundException("Minecraft service not found");
    return row;
  }
  private usable(service: { subscriptionStatus?: string; expiresAt?: Date|null; deletionPending?: boolean; replacementAllocationId?: string|null }) {
    return service.subscriptionStatus === "active" && !service.deletionPending && !service.replacementAllocationId && !planExpired(service);
  }
  private async allocation(service: Awaited<ReturnType<MinecraftAliasesService["ownedService"]>>) {
    return this.aliases.db.collection("allocations").findOne({ serviceId: service._id, nodeId: service.nodeId, protocol: "tcp" }, { sort: { port: 1 } });
  }

  private async cf<T>(config: DnsConfig, path: string, method = "GET", body?: unknown): Promise<T> {
    const response = await fetch("https://api.cloudflare.com/client/v4/zones/" + encodeURIComponent(config.zoneId) + "/dns_records" + path, {
      method, headers: { authorization: "Bearer " + config.token, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10_000),
    });
    const result = await response.json() as { success?: boolean; result?: T };
    if (!response.ok || !result.success) throw new BadRequestException("Managed DNS operation failed. Contact your administrator if this persists.");
    return result.result as T;
  }
  private async records(config: DnsConfig, hostname: string) {
    const result = await this.cf<DnsRecord[]>(config, "?name.exact=" + encodeURIComponent(hostname) + "&per_page=100");
    if (!Array.isArray(result)) throw new BadRequestException("Could not verify DNS records");
    return result.filter(record => record.name.toLowerCase() === hostname);
  }
  private async resolveTarget(target: string) { return new Resolver({ timeout: 2500, tries: 1 }).resolve4(target).catch(() => []); }
  private async config() {
    const config = await this.integrations.minecraftDnsCredentials();
    if (!config) throw new BadRequestException("Custom Minecraft addresses are not configured by your administrator");
    return config;
  }

  /** New addresses have one atomically enforced slot per service. Legacy
   * addresses are preserved and block additional creation until removed. */
  private async reserve(data: Omit<MinecraftAlias, "slot" | "createdAt" | "lastCheckedAt">) {
    await this.indexes();
    if(await this.aliases.exists({serviceId:data.serviceId})) throw new ConflictException("This service already has a custom Minecraft address");
    try { return await this.aliases.create({...data,slot:0,singlePerService:true}); }
    catch(error) {
      if(!duplicate(error)) throw error;
      throw new ConflictException("This service already has an address or that address is allocated");
    }
  }

  async list(serviceId: string, ownerId: string) {
    const service = await this.ownedService(serviceId, ownerId);
    const [config, rows, allocation] = await Promise.all([
      this.integrations.minecraftDnsCredentials(), this.aliases.find({ ownerId: objectId(ownerId),serviceId:service._id }).sort({ createdAt: 1 }), this.allocation(service)
    ]);
    const items = rows.map(row => ({
      id: String(row._id), hostname: row.hostname, port: row.port, serviceId: String(row.serviceId),
      state: row.state === "active" && String(row.serviceId) === serviceId &&
        (!allocation || String(allocation._id) !== String(row.allocationId) || allocation.hostname !== row.target || allocation.port !== row.port)
        ? "removing" : row.state === "active" && String(row.serviceId) === serviceId && !this.usable(service) ? "inactive" : row.state,
    }));
    const primaryId = items.some(row => row.id === service.minecraftAliasId && row.serviceId === serviceId && row.state === "active") ? service.minecraftAliasId : null;
    return { configured: !!config, domain: config?.domain ?? null, limit: CUSTOM_ADDRESS_LIMIT, used: rows.length, items, primaryId, pending:service.minecraftAddressPending===true, error:service.minecraftAddressError??null };
  }

  async create(serviceId: string, ownerId: string, label: string, replaceId?: string) {
    const service = await this.ownedService(serviceId, ownerId);
    if (!this.usable(service)) throw new BadRequestException("Your Minecraft service is not active");
    const config = await this.config();
    const hostname = customMinecraftHostname(label, config.domain);
    const allocation = await this.allocation(service);
    const target = allocation?.hostname;
    if (!allocation || !validDnsHost(target) || target === hostname || target === env.panelDomain.toLowerCase() || !Number.isInteger(allocation.port) || allocation.port < 1 || allocation.port > 65535)
      throw new BadRequestException("Ask your administrator to configure a valid game allocation hostname first");
    // Use the current node public IP, not an obsolete allocation IP. CNAME follows
    // future updates to the admin-managed default hostname without exposing an IP in the API.
    const node = await this.aliases.db.collection("nodes").findOne({ _id: service.nodeId, status: { $ne: "retired" } }, { projection: { ip: 1, gameIngressHostname:1 } });
    const resolved = await this.resolveTarget(target);
    if (!node) throw new BadRequestException("Compute node is unavailable; ask your administrator to verify the allocation.");
    if (!resolved.length) throw new BadRequestException("Default game hostname "+target+" has no IPv4 DNS answer yet. Check the DNS-only node record and wait for propagation; automatic retry is scheduled.");
    if (target!==node.gameIngressHostname && resolved.some(ip => ip !== node.ip)) throw new BadRequestException("Default game hostname "+target+" does not resolve to the configured compute node. Ask your administrator to correct its DNS-only A record and confirm the node public IP; automatic retry is scheduled.");
    // Replacing the one address is not a second allocation or a second slot.
    // Validate the requested DNS name and the current owner before touching DNS.
    if (replaceId !== undefined) {
      const old = await this.aliases.findOne({ _id: objectId(replaceId), serviceId: service._id, ownerId: service.ownerId, state: "active" });
      if (!old || await this.aliases.countDocuments({serviceId: service._id}) !== 1)
        throw new ConflictException("The current address changed or has pending cleanup. Refresh address settings and try again.");
      if (old.hostname === hostname) return this.list(serviceId, ownerId);
      if (await this.aliases.exists({hostname}) || (await this.records(config, hostname)).length ||
          (await this.records(config, "_minecraft._tcp." + hostname)).length)
        throw new ConflictException("That DNS name is already in use");
      if (!await this.removeClaim(old._id, service.ownerId))
        throw new ConflictException("Old DNS removal is pending; wait for cleanup before choosing the new address");
    }
    const row = await this.reserve({
      ownerId: objectId(ownerId), serviceId: objectId(serviceId), allocationId: allocation._id,
      hostname, target, port: allocation.port, zoneId: config.zoneId, state: "creating", leaseUntil: busyLease(),
    });
    try {
      const beforeDns = await this.ownedService(serviceId, ownerId);
      const beforeAllocation = await this.allocation(beforeDns);
      if (!this.usable(beforeDns) || String(beforeAllocation?._id) !== String(row.allocationId) || beforeAllocation?.hostname !== target || beforeAllocation?.port !== row.port) throw new ConflictException("Allocation changed before DNS creation");
      const srvName = "_minecraft._tcp." + hostname;
      if ((await this.records(config, hostname)).length || (await this.records(config, srvName)).length) {
        await row.deleteOne();
        throw new ConflictException("That DNS name is already in use");
      }
      const result = await this.cf<DnsRecord>(config, "", "POST", { type: "CNAME", name: hostname, content: target, proxied: false, ttl: 60, comment: marker(row._id) });
      if (!result?.id || result.name.toLowerCase() !== hostname || result.type !== "CNAME" || result.comment !== marker(row._id)) throw new BadRequestException("DNS creation could not be confirmed");
      const srv = await this.cf<DnsRecord>(config, "", "POST", { type: "SRV", name: srvName, data: { priority: 0, weight: 0, port: row.port, target }, ttl: 60, comment: marker(row._id) });
      if (!srv?.id || srv.name.toLowerCase() !== srvName || srv.type !== "SRV" || srv.comment !== marker(row._id)) throw new BadRequestException("Minecraft port DNS record could not be confirmed");
      const current = await this.ownedService(serviceId, ownerId);
      const appAllocation = await this.allocation(current);
      if (!this.usable(current) || String(appAllocation?._id) !== String(row.allocationId) || appAllocation?.hostname !== target || appAllocation?.port !== row.port) throw new ConflictException("Allocation changed while creating the address");
      const confirmed = await this.aliases.updateOne({ _id: row._id, state: "creating", leaseUntil: { $gt: new Date() } }, { $set: { state: "active" }, $unset: { leaseUntil: "" } });
      if (!confirmed.modifiedCount) throw new ConflictException("Address creation lease expired; DNS cleanup pending");
      await this.aliases.db.collection("services").updateOne({ _id: current._id, ownerId: current.ownerId, deletionPending: { $ne: true } }, { $set: { minecraftAliasId: String(row._id),minecraftAddressPending:false },$unset:{minecraftAddressError:""} });
      return this.list(serviceId, ownerId);
    } catch (error) {
      // An ambiguous DNS write can have succeeded. Keep the slot reserved and
      // let the sweep remove only records marked with this reservation's ID.
      await this.aliases.updateOne({ _id: row._id, state: "creating" }, { $set: { state: "removing" } });
      throw error;
    }
  }

  async primary(serviceId: string, ownerId: string, aliasId: string | null) {
    const service = await this.ownedService(serviceId, ownerId);
    if (!this.usable(service)) throw new BadRequestException("Service is not active");
    if (aliasId !== null) {
      const allocation = await this.allocation(service);
      const row = await this.aliases.findOne({ _id: objectId(aliasId), serviceId: service._id, ownerId: service.ownerId, state: "active", allocationId: allocation?._id, target: allocation?.hostname, port: allocation?.port });
      if (!allocation || !row) throw new NotFoundException("Address not found");
    }
    await this.aliases.db.collection("services").updateOne({ _id: service._id, ownerId: service.ownerId, deletionPending: { $ne: true } }, aliasId === null ? { $unset: { minecraftAliasId: "" } } : { $set: { minecraftAliasId: aliasId } });
    return this.list(serviceId, ownerId);
  }

  private async cleanup(row: MinecraftAliasDocument) {
    const config = await this.integrations.minecraftDnsCredentialsFor(row.hostname,row.zoneId);
    if (!config || config.zoneId !== row.zoneId) throw new BadRequestException("Restore the original DNS zone before removing this address");
    for (const [name, type] of [[row.hostname, "CNAME"], ["_minecraft._tcp." + row.hostname, "SRV"]]) {
      const owned = (record: DnsRecord) => record.comment === marker(row._id) && record.type === type;
      // Only remove DNS records created by this exact reservation.
      for (const record of (await this.records(config, name)).filter(owned)) {
        await this.cf(config, "/" + encodeURIComponent(record.id), "DELETE");
      }
      // Keep the reservation if a provider reports success but the record still exists.
      if ((await this.records(config, name)).some(owned)) {
        throw new BadRequestException("Cloudflare DNS removal could not yet be confirmed");
      }
    }
    await this.aliases.db.collection("services").updateOne({ _id: row.serviceId, minecraftAliasId: String(row._id) }, { $unset: { minecraftAliasId: "" } });
    await this.aliases.deleteOne({ _id: row._id, state: "removing", leaseUntil: row.leaseUntil });
  }

  private async removeClaim(id: Types.ObjectId, ownerId?: Types.ObjectId) {
    const lease = busyLease();
    const row = await this.aliases.findOneAndUpdate({ _id: id, ...(ownerId ? { ownerId } : {}), $or: [{ leaseUntil: null }, { leaseUntil: { $lte: new Date() } }] },
      { $set: { state: "removing", leaseUntil: lease, lastCheckedAt: new Date() } }, { new: true });
    if (!row) return false;
    try { await this.cleanup(row); return !(await this.aliases.exists({ _id: row._id })); }
    catch { await this.aliases.updateOne({ _id: row._id, leaseUntil: lease }, { $unset: { leaseUntil: "" } }); return false; }
  }

  async remove(serviceId: string, ownerId: string, aliasId: string) {
    await this.ownedService(serviceId, ownerId);
    if (!await this.aliases.exists({ _id: objectId(aliasId), ownerId: objectId(ownerId),serviceId:objectId(serviceId) })) throw new NotFoundException("Address not found");
    // An owner explicitly removing the alias wants to use the allocation.
    // Cancel pending automatic provisioning so it cannot recreate the name.
    await this.aliases.db.collection("services").updateOne({_id:objectId(serviceId),ownerId:objectId(ownerId)},
      {$set:{minecraftAddressPending:false},$unset:{subdomain:"",minecraftAddressError:""}});
    if (!await this.removeClaim(objectId(aliasId), objectId(ownerId))) throw new ConflictException("DNS removal is pending; the slot will be released after cleanup");
    return this.list(serviceId, ownerId);
  }

  /** Finalization barrier for service deletion. Process one claim per queue pass
   * to bound Cloudflare requests within the service deletion lease. A concurrent
   * sweep may already have removed the claim, so check the database again. */
  async removeForService(serviceId: string): Promise<boolean> {
    const filter = { serviceId: objectId(serviceId) };
    const row = await this.aliases.findOne(filter).sort({ lastCheckedAt: 1 });
    if (row) await this.removeClaim(row._id);
    return !(await this.aliases.exists(filter));
  }

  private async provisionPending() {
    const collection=this.aliases.db.collection<ServiceRow>("services");
    const row=await collection.findOneAndUpdate({type:"minecraft",minecraftAddressPending:true,status:{$in:["online","offline"]},subscriptionStatus:"active",deletionPending:{$ne:true},replacementAllocationId:null,$and:[{$or:[{expiresAt:null},{expiresAt:{$gt:new Date()}}]},{$or:[{minecraftAddressCheckedAt:null},{minecraftAddressCheckedAt:{$lte:new Date(Date.now()-60_000)}}]}]},{$set:{minecraftAddressCheckedAt:new Date()}},{sort:{minecraftAddressCheckedAt:1},returnDocument:"after"});
    if(!row)return;
    try {
      const existing=await this.aliases.findOne({serviceId:row._id,state:"active",ownerId:row.ownerId});
      if(existing) {
        await collection.updateOne({_id:row._id,ownerId:row.ownerId,minecraftAddressPending:true,deletionPending:{$ne:true}},{$set:{minecraftAddressPending:false,minecraftAliasId:String(existing._id)},$unset:{minecraftAddressError:""}});
        return;
      }
      const allocation=await this.allocation(row);
      if (!allocation || !validDnsHost(allocation.hostname))
        throw new BadRequestException("Waiting for a valid game allocation hostname");
      // A manually created hostname is already a usable address with its port;
      // only shared/automatically provisioned pools need a generated alias.
      const firstAction=allocation.history?.[0]?.action;
      const automaticPool=firstAction==="bulk" || firstAction==="auto-lease";
      const finishDirect=async()=>collection.updateOne(
        {_id:row._id,ownerId:row.ownerId,minecraftAddressPending:true,deletionPending:{$ne:true}},
        {$set:{minecraftAddressPending:false},$unset:{minecraftAddressError:""}});
      if (row.subdomain) {
        const config=await this.integrations.minecraftDnsCredentials();
        if (config && customMinecraftHostname(row.subdomain,config.domain)===allocation.hostname) {
          await finishDirect();
          return;
        }
        await this.create(String(row._id),String(row.ownerId),row.subdomain);
        return;
      }
      if (!automaticPool) {
        await finishDirect();
        return;
      }
      for (let attempt=0; attempt<4; attempt++) {
        try {
          await this.create(String(row._id),String(row.ownerId),automaticMinecraftLabel(String(row._id),attempt));
          return;
        } catch (error) {
          // Only rotate a verified name collision, never an ambiguous DNS
          // write or concurrent reservation. Custom names are never changed.
          const nameConflict = error instanceof ConflictException &&
            ["That DNS name is already in use","This service already has an address or that address is allocated"].includes(error.message);
          if (!nameConflict || attempt===3 || await this.aliases.exists({serviceId:row._id})) throw error;
        }
      }
    } catch(error) {
      await collection.updateOne({_id:row._id,ownerId:row.ownerId,minecraftAddressPending:true},{$set:{minecraftAddressError:error instanceof BadRequestException||error instanceof ConflictException?error.message:"DNS provisioning could not be confirmed; retry scheduled"}});
    }
  }

  private async sweep() {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const rows = await this.aliases.find({ $or: [{ leaseUntil: null }, { leaseUntil: { $lte: new Date() } }] }).sort({ lastCheckedAt: 1 }).limit(50);
      for (const row of rows) {
        await this.aliases.updateOne({ _id: row._id }, { $set: { lastCheckedAt: new Date() } });
        if (row.state !== "active") { await this.removeClaim(row._id); continue; }
        const service = await this.ownedService(String(row.serviceId), String(row.ownerId)).catch(error => { if (error instanceof NotFoundException) return null; throw error; });
        const allocation = service && await this.allocation(service);
        if (!service || service.deletionPending || !allocation || String(allocation._id) !== String(row.allocationId) || allocation.hostname !== row.target || allocation.port !== row.port) await this.removeClaim(row._id);
      }
      await this.provisionPending();
    } finally { this.sweeping = false; }
  }
}


