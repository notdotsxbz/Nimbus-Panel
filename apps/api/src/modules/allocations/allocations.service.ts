import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { isIP } from "node:net";
import type { Protocol } from "@nimbus/shared";
import { env } from "../../config/env";
import { AuditService } from "../audit/audit.service";
import { Allocation, AllocationDocument } from "./allocation.schema";

@Injectable()
export class AllocationsService {
  constructor(
    @InjectModel(Allocation.name) private readonly allocations: Model<AllocationDocument>,
    private readonly audit: AuditService,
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
    return this.allocations.find(filter).populate("serviceId", "name type").populate("nodeId", "name ip").limit(200);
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
  async allocate(nodeId: string, ip: string, port: number, protocol: Protocol, actorId: string, hostname?: string) {
    await this.validateNode(nodeId, ip, protocol);
    ip = ip.trim();
    const alias = this.normalizeHostname(hostname);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new BadRequestException("Port out of range");
    const clash = await this.allocations.findOne({ nodeId, port, protocol });
    if (clash) throw new ConflictException("That node/ip/port/protocol combination is already allocated");
    const allocation = await this.allocations.create({
      nodeId: new Types.ObjectId(nodeId),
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
      $set: { ip, ...(hostname ? { hostname } : {}) },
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

  async assignToService(id: string, serviceId: string) {
    return this.allocations.findByIdAndUpdate(id, { serviceId }, { new: true });
  }
}
