import { BadRequestException, Body, Controller, ForbiddenException, Get, Global, Injectable, Module, Patch, ServiceUnavailableException } from "@nestjs/common";
import { InjectConnection } from "@nestjs/mongoose";
import { Connection } from "mongoose";
import { Public } from "../../common/public.decorator";
import { CurrentUser, Roles, type AuthUser } from "../../common/auth.decorators";
import { AuditModule } from "../audit/audit.module";
import { AuditService } from "../audit/audit.service";

@Injectable()
export class MaintenanceService {
  constructor(@InjectConnection() private readonly db: Connection, private readonly audit: AuditService) {}
  async status() {
    const row = await this.db.collection<{_id:string;enabled:boolean}>("platform_settings").findOne({_id:"maintenance"});
    return {enabled: row?.enabled === true};
  }
  async assertAccess(role: string) {
    if (role === "owner" || role === "admin") return;
    if ((await this.status()).enabled) throw new ServiceUnavailableException({message:"NIMBUS is temporarily under maintenance. Please try again later.",code:"MAINTENANCE"});
  }
  async set(enabled: unknown, actor: AuthUser) {
    if (!["owner","admin"].includes(actor.role)) throw new ForbiddenException("Administrator required");
    if (typeof enabled !== "boolean") throw new BadRequestException("enabled must be a boolean");
    await this.db.collection<{_id:string;enabled:boolean}>("platform_settings").updateOne({_id:"maintenance"},{$set:{enabled}},{upsert:true});
    await this.audit.log({actorId:actor.id,action:enabled?"platform.maintenance.enabled":"platform.maintenance.disabled",sensitive:true});
    return {enabled};
  }
}
@Controller("maintenance")
export class MaintenanceController {
  constructor(private readonly maintenance: MaintenanceService) {}
  @Public()
  @Get()
  status(){return this.maintenance.status();}
  @Patch()
  @Roles("owner","admin")
  set(@Body() body:{enabled:boolean},@CurrentUser() actor:AuthUser){return this.maintenance.set(body.enabled,actor);}
}
@Global()
@Module({imports:[AuditModule],controllers:[MaintenanceController],providers:[MaintenanceService],exports:[MaintenanceService]})
export class MaintenanceModule {}
