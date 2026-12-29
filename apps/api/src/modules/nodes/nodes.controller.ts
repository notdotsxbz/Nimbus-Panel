import {
  BadRequestException,
  Query,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request } from "express";
import { SkipThrottle } from "@nestjs/throttler";
import { Public } from "../../common/public.decorator";
import { Roles } from "../../common/auth.decorators";
import { CurrentUser, type AuthUser } from "../../common/auth.decorators";
import { NodesService } from "./nodes.service";

@Controller("nodes")
export class NodesController {
  constructor(private readonly nodes: NodesService) {}

  @SkipThrottle()
  // Node management uses role authentication; shared reverse-proxy IP limits
  // otherwise reject legitimate dashboard polling and edits with HTTP 429.
  @Get()
  @Roles("owner", "admin", "staff")
  list() {
    return this.nodes.list();
  }

  @Get(":id/disk-quota")
  @Roles("owner","admin")
  quota(@Param("id") id:string){return this.nodes.quotaCapabilities(id);}
  @Post(":id/agent-target")
  @Roles("owner","admin")
  agentTarget(@Param("id") id:string,@Body() dto:{commit?:unknown},@CurrentUser() actor:AuthUser){return this.nodes.setAgentTarget(id,dto?.commit,actor.id);}
  @Post(":id/diagnostics")
  @Roles("owner","admin")
  diagnostics(@Param("id") id:string,@Body() dto:{action?:unknown},@CurrentUser() actor:AuthUser){return this.nodes.diagnostics(id,dto?.action,actor.id);}
  @Get("recycle")
  @Roles("owner","admin")
  recycleList(){return this.nodes.listRecycled();}
  @Post(":id/recycle")
  @Roles("owner","admin")
  recycle(@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.nodes.recycleNode(id,actor.id);}
  @Post(":id/recycle/restore")
  @Roles("owner","admin")
  restore(@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.nodes.restoreNode(id,actor.id);}
  @Post(":id/recycle/purge")
  @Roles("owner","admin")
  purge(@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.nodes.purgeNode(id,actor);}
  @SkipThrottle()
  @Get("capacity")
  @Roles("owner", "admin", "staff")
  capacity(@Query("ramMb") ram?:string,@Query("diskGb") disk?:string) {
    const parse=(v:string|undefined)=>{if(v===undefined)return 0;if(!/^\d{1,9}$/.test(v))throw new BadRequestException("Invalid resource footprint");return Number(v);};
    return this.nodes.findCapacity(parse(ram), parse(disk));
  }

  // Node enrollment is an authenticated admin operation. Shared reverse-proxy IP
  // rate limits must not block legitimate node registration.
  @SkipThrottle()
  @Post()
  @Roles("owner", "admin")
  create(@Body() dto: Parameters<NodesService["create"]>[0], @CurrentUser() actor: AuthUser) {
    return this.nodes.create(dto, actor.id);
  }

  /** Edit node metadata/capacity. */
  @SkipThrottle()
  @Patch(":id")
  @Roles("owner", "admin")
  update(
    @Param("id") id: string,
    @Body() dto: Parameters<NodesService["updateNode"]>[1],
    @CurrentUser() actor: AuthUser,
  ) {
    return this.nodes.updateNode(id, dto, actor.id);
  }

  /** Cached heartbeat + staleness; marks the node offline when stale. */
  @SkipThrottle()
  @Post(":id/refresh-health")
  @Roles("owner", "admin", "staff")
  refreshHealth(@Param("id") id: string) {
    return this.nodes.refreshHealth(id);
  }

  @Post(":id/check-agent")
  @Roles("owner", "admin")
  checkAgent(@Param("id") id: string) {
    return this.nodes.checkAgent(id);
  }

  @SkipThrottle()
  @Get(":id/workloads")
  @Roles("owner", "admin", "staff")
  workloads(@Param("id") id: string) {
    return this.nodes.workloads(id);
  }

  @SkipThrottle()
  @Get(":id/allocations")
  @Roles("owner", "admin", "staff")
  allocations(@Param("id") id: string) {
    return this.nodes.listAllocations(id);
  }

  /** Revoke the agent credential; node returns to enrolling with a new token. */
  @SkipThrottle()
  @Post(":id/revoke-credentials")
  @Roles("owner", "admin")
  revokeCredentials(@Param("id") id: string, @CurrentUser() actor: AuthUser) {
    return this.nodes.revokeCredentials(id, actor.id);
  }

  /**
   * Delete Node — mode: "safe" (empty nodes only) or "force"
   * (owner-only, re-authentication + exact node name).
   */
  @SkipThrottle()
  @Delete(":id")
  @Roles("owner", "admin")
  remove(
    @Param("id") id: string,
    @CurrentUser() actor: AuthUser,
    @Body() dto: { mode?: "safe" | "force"; confirmName?: string; password?: string },
  ) {
    return this.nodes.removeNode(id, dto.mode === "force" ? "force" : "safe", actor, dto.confirmName, dto.password);
  }

  @SkipThrottle()
  @Post(":id/maintenance")
  @Roles("owner", "admin")
  maintenance(
    @Param("id") id: string,
    @Body() dto: { enabled: boolean },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.nodes.setMaintenance(id, dto.enabled, actor.id);
  }

  // ── Agent-facing endpoints (authenticated with enrollment / node tokens) ──

  @Public()
  @Post("agent/enroll")
  async enroll(@Body() body: { nodeId: string; jti: string }) {
    const agentToken = await this.nodes.completeEnrollment(body.nodeId, body.jti);
    return { agentToken };
  }

  @Public()
  @SkipThrottle()
  @Put("agent/heartbeat")
  async heartbeat(@Req() req: Request, @Body() hb: Record<string, number | string>) {
    const nodeId = req.headers["x-nimbus-node"] as string | undefined;
    const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
    if (!nodeId || !token) throw new UnauthorizedException("Missing agent credentials");
    if (!hb || typeof hb !== "object" || Array.isArray(hb)) throw new UnauthorizedException("Invalid heartbeat payload");
    const node = await this.nodes.authenticateAgent(nodeId, token);
    return this.nodes.heartbeat(node, hb as never);
  }
}

