import { Body, Controller, Delete, Get, Param, Patch, Post } from "@nestjs/common";
import { CurrentUser, Roles, type AuthUser } from "../../common/auth.decorators";
import { AllocationsService } from "./allocations.service";

@Controller("allocations")
export class AllocationsController {
  constructor(private readonly allocations: AllocationsService) {}

  @Get()
  @Roles("owner", "admin", "staff")
  list() {
    return this.allocations.list();
  }

  @Post("bulk")
  @Roles("owner", "admin")
  bulk(@Body() dto: { nodeId:string; start:number; end:number; managedDns:boolean;domain?:string }, @CurrentUser() actor:AuthUser) {
    return this.allocations.bulk(dto.nodeId,dto.start,dto.end,dto.managedDns,actor.id,dto.domain);
  }

  @Post("bulk-ip")
  @Roles("owner","admin")
  bulkIp(@Body() dto:{ids:unknown;ip:unknown},@CurrentUser() actor:AuthUser){return this.allocations.bulkEditIp(dto?.ids,dto?.ip,actor.id);}

  @Post("bulk-delete")
  @Roles("owner","admin")
  bulkDelete(@Body() dto:{ids:unknown},@CurrentUser() actor:AuthUser){return this.allocations.bulkRelease(dto?.ids,actor.id);}

  @Post("auto")
  @Roles("owner", "admin")
  auto(
    @Body() dto: { nodeId: string; ip: string; protocol: "tcp" | "udp"; hostname?: string },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.allocations.autoAllocate(dto.nodeId, dto.ip, dto.protocol, actor.id, dto.hostname);
  }

  @Post()
  @Roles("owner", "admin")
  allocate(
    @Body() dto: { nodeId: string; ip: string; port: number; protocol: "tcp" | "udp"; hostname?: string; managedDns?: boolean },
    @CurrentUser() actor: AuthUser,
  ) {
    return this.allocations.allocate(dto.nodeId, dto.ip, dto.port, dto.protocol, actor.id, dto.hostname, dto.managedDns === true);
  }

  @Patch(":id")
  @Roles("owner", "admin")
  edit(@Param("id") id: string, @Body() dto: { ip: string; hostname: string }, @CurrentUser() actor: AuthUser) {
    return this.allocations.edit(id, dto, actor.id);
  }

  @Patch(":id/hostname")
  @Roles("owner", "admin")
  setHostname(@Param("id") id: string, @Body() dto: { hostname: string }, @CurrentUser() actor: AuthUser) {
    return this.allocations.setHostname(id, dto.hostname, actor.id);
  }

  @Delete(":id")
  @Roles("owner", "admin")
  release(@Param("id") id: string, @CurrentUser() actor: AuthUser) {
    return this.allocations.release(id, actor.id);
  }
}



