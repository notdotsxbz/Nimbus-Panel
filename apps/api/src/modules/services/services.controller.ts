import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Patch, Post } from "@nestjs/common";
import { CurrentUser, Roles, type AuthUser } from "../../common/auth.decorators";
import { ServicesService } from "./services.service";

@Controller("services")
export class ServicesController {
  constructor(private readonly services: ServicesService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.services.listLive(user);
  }

  @Get("stats")
  @Roles("owner", "admin", "staff")
  stats() {
    return this.services.stats();
  }

  @Get(":id")
  get(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    return this.services.getLive(id, user);
  }

  @Get(":id/access")
  access(@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.services.listAccess(id,actor);}
  @Post(":id/access")
  grant(@Param("id") id:string,@CurrentUser() actor:AuthUser,@Body() dto:{email?:string;permissions?:string[]}){return this.services.grantAccess(id,actor,dto.email,dto.permissions);}
  @Delete(":id/access/:userId")
  revoke(@Param("id") id:string,@Param("userId") userId:string,@CurrentUser() actor:AuthUser){return this.services.revokeAccess(id,actor,userId);}

  @Get(":id/telemetry")
  telemetry(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    return this.services.telemetry(id, user);
  }

  @Post("linux-container")
  @Roles("owner", "admin")
  linuxContainer(@Body() dto:{name:string;ownerId:string;nodeId:string;ramMb:number;diskGb:number;cpuPercent:number;version:string;durationDays?:number},@CurrentUser() actor:AuthUser){
    if(!dto||typeof dto.name!=="string"||!dto.name.trim()||dto.name.length>63||typeof dto.ownerId!=="string"||!/^[a-f0-9]{24}$/.test(dto.ownerId)||typeof dto.nodeId!=="string"||!/^[a-f0-9]{24}$/.test(dto.nodeId)||!Number.isInteger(dto.ramMb)||dto.ramMb<256||dto.ramMb>262144||!Number.isInteger(dto.diskGb)||dto.diskGb<1||dto.diskGb>100000||!Number.isInteger(dto.cpuPercent)||dto.cpuPercent<10||dto.cpuPercent>400||!["22.04","24.04"].includes(dto.version)) throw new BadRequestException("Invalid Linux container configuration");
    return this.services.create({name:dto.name.trim(),ownerId:dto.ownerId,nodeId:dto.nodeId,ramMb:dto.ramMb,diskGb:dto.diskGb,cpuPercent:dto.cpuPercent,durationDays:dto.durationDays,type:"docker",dockerImage:"ubuntu:"+dto.version,software:"linux-container",softwareVersion:dto.version,startupCommand:["sleep","infinity"]},actor);
  }

  @Post()
  @Roles("owner", "admin")
  create(@Body() dto: Parameters<ServicesService["create"]>[0], @CurrentUser() actor: AuthUser) {
    return this.services.create(dto, actor);
  }

  @Patch(":id/owner")
  @Roles("owner")
  assignOwner(@Param("id") id: string, @Body() dto: { ownerId: string }, @CurrentUser() actor: AuthUser) {
    return this.services.assignOwner(id, dto.ownerId, actor);
  }

  @Patch(":id/expiry")
  @Roles("owner", "admin")
  setExpiry(@Param("id") id: string, @Body() dto: { days?: number | null; months?: number | null }, @CurrentUser() actor: AuthUser) {
    if (dto.months !== undefined && dto.days !== undefined) throw new BadRequestException("Choose days or months, not both");
    if (dto.months !== undefined) return this.services.setPlanMonths(id, dto.months, actor);
    return this.services.setExpiry(id, dto.days, actor);
  }

  @Post(":id/extend-plan")
  @Roles("owner", "admin")
  extendPlan(@Param("id") id: string, @CurrentUser() actor: AuthUser) {
    return this.services.extendPlan(id, actor);
  }

  @Post(":id/suspend")
  @Roles("owner", "admin")
  suspend(@Param("id") id: string, @CurrentUser() actor: AuthUser) {
    return this.services.suspend(id, actor);
  }

  @Post(":id/unsuspend")
  @Roles("owner", "admin")
  unsuspend(@Param("id") id: string, @CurrentUser() actor: AuthUser) {
    return this.services.unsuspend(id, actor);
  }

  @Post(":id/replace-allocation")
  @Roles("owner", "admin")
  replaceAllocation(@Param("id") id: string, @CurrentUser() actor: AuthUser, @Body() dto: { allocationId: string }) {
    return this.services.replaceAllocation(id, dto.allocationId, actor);
  }

  @Post(":id/retry-install")
  @Roles("owner", "admin")
  retryInstall(@Param("id") id: string, @CurrentUser() actor: AuthUser, @Body() dto?: { backgroundInstall?: boolean }) {
    return this.services.retryInstall(id, actor, dto?.backgroundInstall === true);
  }

  @Get(":id/migration")
  @Roles("owner","admin")
  migration(@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.services.migrationStatus(id,actor);}
  @Post(":id/migration")
  @Roles("owner","admin")
  beginMigration(@Param("id") id:string,@CurrentUser() actor:AuthUser,@Body() dto:{targetNodeId?:unknown}){return this.services.beginMigration(id,dto?.targetNodeId,actor);}
  @Post(":id/migration/complete")
  @Roles("owner","admin")
  completeMigration(@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.services.completeMigration(id,actor);}
  @Post(":id/migration/finalize")
  @Roles("owner","admin")
  finalizeMigration(@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.services.finalizeMigration(id,actor);}
  @Post(":id/migration/cancel")
  @Roles("owner","admin")
  cancelMigration(@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.services.cancelMigration(id,actor);}
  @Post(":id/recycle")
  @Roles("owner","admin")
  recycle(@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.services.recycle(id,actor);}
  @Post(":id/recycle/restore")
  @Roles("owner","admin")
  restoreRecycled(@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.services.restoreRecycled(id,actor);}

  @Delete(":id")
  @HttpCode(202)
  @Roles("owner", "admin")
  remove(@Param("id") id: string, @CurrentUser() actor: AuthUser) {
    return this.services.remove(id, actor);
  }

  @Post(":id/remove-orphan")
  @Roles("owner")
  removeOrphan(@Param("id") id: string, @CurrentUser() actor: AuthUser, @Body() dto: { confirmedId: string; verifiedAbsent: boolean }) {
    return this.services.removeOrphan(id, actor, dto.confirmedId, dto.verifiedAbsent);
  }

  /** start | stop | restart | reinstall */
  @Post(":id/power/:action")
  async power(
    @Param("id") id: string,
    @Param("action") action: "start" | "stop" | "restart" | "reinstall",
    @CurrentUser() actor: AuthUser,
  ) {
    const result=await this.services.power(id, action, actor); return {status:result.status};
  }
}
