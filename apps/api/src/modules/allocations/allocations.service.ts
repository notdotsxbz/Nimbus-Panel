import { isIP } from "node:net";
import { BadRequestException, ConflictException, Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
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

  async list(filter: Record<string, unknown> = {}) {
    return this.allocations.find(filter).populate("serviceId", "name type").populate("nodeId", "name ip").limit(200);
  }

  /** Automatic allocation inside the configured range with conflict checking. */
  async autoAllocate(nodeId: string, ip: string, protocol: Protocol, actorId: string) {
    this.validate(nodeId, ip, protocol);
    const used = await this.allocations.find({ nodeId, ip, protocol }, "port");
    const taken = new Set(used.map((a) => a.port));
    for (let port = env.portRangeStart; port <= env.portRangeEnd; port++) {
      if (!taken.has(port)) {
        try { return await this.allocate(nodeId, ip, port, protocol, actorId); } catch (error) { if (!(error instanceof ConflictException)) throw error; }
      }
    }
    throw new ConflictException(`No free ports in range ${env.portRangeStart}–${env.portRangeEnd} on ${ip}`);
  }

  private validate(nodeId: string, ip: string, protocol: Protocol) {
    if (typeof nodeId !== "string" || !/^[a-f0-9]{24}$/i.test(nodeId)) throw new BadRequestException("Select a valid compute node");
    if (typeof ip !== "string" || !isIP(ip)) throw new BadRequestException("Enter a valid IP address");
    if (protocol !== "tcp" && protocol !== "udp") throw new BadRequestException("Select TCP or UDP");
  }

  /** Manual allocation with full uniqueness check on (node, ip, port, protocol). */
  async allocate(nodeId: string, ip: string, port: number, protocol: Protocol, actorId: string) {
    this.validate(nodeId, ip, protocol);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new BadRequestException("Port out of range");
    const clash = await this.allocations.findOne({ nodeId, ip, port, protocol });
    if (clash) throw new ConflictException("That node/ip/port/protocol combination is already allocated");
    const allocation = await this.allocations.create({
      nodeId: new Types.ObjectId(nodeId),
      ip,
      port,
      protocol,
      history: [{ at: new Date(), action: "allocate", byUserId: actorId }],
    }).catch((error: unknown) => { if ((error as { code?: number })?.code === 11000) throw new ConflictException("Port already allocated"); throw error; });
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

  async release(id: string, actorId: string) {
    const allocation = await this.allocations.findById(id);
    if (!allocation) throw new BadRequestException("Unknown allocation");
    if (allocation.serviceId) throw new BadRequestException("Release the service allocation first");
    allocation.reserved = false;
    allocation.history.push({ at: new Date(), action: "release", byUserId: actorId });
    await allocation.deleteOne();
    await this.audit.log({ actorId, action: "allocations.release", targetId: id, sensitive: true });
    return { ok: true };
  }

  async assignToService(id: string, serviceId: string) {
    return this.allocations.findByIdAndUpdate(id, { serviceId }, { new: true });
  }
}
