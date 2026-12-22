import { BadRequestException, Body, Controller, Get, Param, Post, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { CurrentUser, type AuthUser } from "../../common/auth.decorators";
import { AuditService } from "../audit/audit.service";
import { NodesService } from "../nodes/nodes.service";
import { optimizeProperties } from "./minecraft-optimization";
import { ServicesService } from "../services/services.service";

/**
 * Universal console + file manager proxy. Every operation is:
 *  - ownership-checked server-side (customers touch only their own services)
 *  - relayed to the node agent over the authenticated agent API
 *  - audited when destructive
 * The panel never exposes agent credentials to the browser.
 */
@Controller()
export class ConsoleFilesController {
  constructor(
    private readonly services: ServicesService,
    private readonly nodes: NodesService,
    private readonly audit: AuditService,
  ) {}

  private async agentTarget(id: string, user: AuthUser) {
    const service = await this.services.get(id, user); // ownership enforced here
    const node = await this.nodes.get((service.nodeId as { _id: unknown }).toString());
    return { service, node };
  }

  // ── Console ──────────────────────────────────────────────────────

  @Get("services/:id/console/logs")
  async logs(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Query("tail") tail = "300",
  ) {
    const { service, node } = await this.agentTarget(id, user);
    const safeTail = Math.min(Math.max(parseInt(tail, 10) || 300, 1), 2000);
    const out = await this.nodes.agentCall(node, `/logs/${service._id}?tail=${safeTail}`, undefined, "GET");
    return out;
  }

  @Post("services/:id/console/exec")
  async exec(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: { command?: string },
  ) {
    if (typeof dto.command !== "string" || !dto.command.trim() || dto.command.length > 500 || /[\r\n\x00]/.test(dto.command)) {
      throw new BadRequestException("Command must be 1–500 characters");
    }
    const { service, node } = await this.agentTarget(id, user);
    const minecraft = service.type === "minecraft";
    const out = await this.nodes.agentCall(node, `/exec/${service._id}`, {
      command: dto.command,
      minecraft,
    });
    if (out?.error) throw new BadRequestException(out.lines?.join(" ") || "Console command failed");
    await this.audit.log({
      actorId: user.id,
      action: "console.exec",
      targetId: id,
      detail: dto.command.slice(0, 120),
    });
    return out;
  }

  @Post("services/:id/optimize")
  async optimize(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    const { service, node } = await this.agentTarget(id, user);
    if (service.type !== "minecraft" || !/^minecraft-(vanilla|paper|purpur|spigot|folia|fabric|quilt|forge|neoforge)$/.test(service.software ?? "")) throw new BadRequestException("Optimization supports managed Java Minecraft servers.");
    if (service.status !== "offline") throw new BadRequestException("Stop the server before optimizing.");
    const metrics = await this.nodes.agentCall(node, `/services/${service._id}/metrics`, undefined, "GET");
    if (metrics?.running !== false) throw new BadRequestException("Could not confirm that the server is stopped.");
    const base = `/files/${service._id}`;
    const original = await this.nodes.agentCall(node, base + "/read?path=%2Fserver.properties", undefined, "GET");
    if (typeof original?.content !== "string" || !original.content.trim()) throw new BadRequestException("Existing server.properties is unavailable.");
    const optimized = optimizeProperties(original.content, service.ramMb);
    if (!Object.keys(optimized.changes).length) return { changes: {}, backup: null };
    const backup = "/server.properties.pre-optimize-" + Date.now() + ".bak";
    const saved = await this.nodes.agentCall(node, base + "/write?path=" + encodeURIComponent(backup), { content: original.content });
    if (saved?.ok !== true) throw new BadRequestException("Could not confirm the properties backup.");
    const written = await this.nodes.agentCall(node, base + "/write?path=%2Fserver.properties", { content: optimized.content });
    if (written?.ok !== true) throw new BadRequestException("Could not confirm optimization. Original settings are saved at " + backup);
    await this.audit.log({ actorId: user.id, action: "minecraft.optimize", targetId: id, detail: JSON.stringify(optimized.changes) });
    return { changes: optimized.changes, backup };
  }

  // ── File manager ─────────────────────────────────────────────────

  @Get("services/:id/files")
  async list(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Query("path") path = "/",
  ) {
    const { service, node } = await this.agentTarget(id, user);
    return this.nodes.agentCall(node, `/files/${service._id}/list?path=${encodeURIComponent(path)}`, undefined, "GET");
  }

  @Get("services/:id/files/content")
  async read(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Query("path") path: string,
  ) {
    const { service, node } = await this.agentTarget(id, user);
    return this.nodes.agentCall(node, `/files/${service._id}/read?path=${encodeURIComponent(path)}`, undefined, "GET");
  }

  @Post("services/:id/files/upload")
  async upload(@Param("id") id: string, @CurrentUser() user: AuthUser, @Query("path") path: string, @Req() req: Request) {
    const { service, node } = await this.agentTarget(id, user);
    const limit = 100 * 1024 * 1024;
    const size = Number(req.headers["content-length"]);
    if (!path || path === "/" || req.headers["content-type"] !== "application/octet-stream" ||
        !Number.isSafeInteger(size) || size < 0 || size > limit) throw new BadRequestException("Upload must be a binary file of at most 100 MiB");
    const result = await this.nodes.uploadServiceFile(node, service._id.toString(), path, req, size);
    await this.audit.log({ actorId: user.id, action: "files.upload", targetId: id, detail: path });
    return result;
  }

  @Post("services/:id/files/write")
  async write(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: { path?: string; content?: string },
  ) {
    const { service, node } = await this.agentTarget(id, user);
    const out = await this.nodes.agentCall(node, `/files/${service._id}/write?path=${encodeURIComponent(dto.path ?? "/")}`, { content: dto.content ?? "" });
    await this.audit.log({ actorId: user.id, action: "files.write", targetId: id, detail: dto.path });
    return out;
  }

  @Post("services/:id/files/mkdir")
  async mkdir(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: { path?: string },
  ) {
    const { service, node } = await this.agentTarget(id, user);
    return this.nodes.agentCall(node, `/files/${service._id}/mkdir?path=${encodeURIComponent(dto.path ?? "/")}`, {});
  }

  @Post("services/:id/files/delete")
  async remove(
    @Req() _req: Request,
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: { path?: string },
  ) {
    const { service, node } = await this.agentTarget(id, user);
    const out = await this.nodes.agentCall(node, `/files/${service._id}/delete?path=${encodeURIComponent(dto.path ?? "/")}`, {});
    await this.audit.log({ actorId: user.id, action: "files.delete", targetId: id, detail: dto.path, sensitive: true });
    return out;
  }

  @Post("services/:id/files/rename")
  async rename(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: { path?: string; to?: string },
  ) {
    const { service, node } = await this.agentTarget(id, user);
    return this.nodes.agentCall(node, `/files/${service._id}/rename?path=${encodeURIComponent(dto.path ?? "/")}`, { to: dto.to });
  }
}

