import { Controller, Get, Query } from "@nestjs/common";
import { Roles } from "../../common/auth.decorators";
import { AuditService } from "./audit.service";

@Controller("audit")
@Roles("owner","admin")
export class AuditController {
  constructor(private readonly audit: AuditService) {}
  @Get()
  async list(@Query("page") page?:string){
    const n=Number(page??1);
    const safe=Number.isSafeInteger(n)&&n>=1&&n<=1000?n:1;
    const rows=await this.audit.find({},51,(safe-1)*50);
    // Do not expose free-form diagnostic details, credentials or source IPs.
    return {items:rows.slice(0,50).map(row=>({_id:row._id,actorId:row.actorId,action:row.action,targetType:row.targetType,targetId:row.targetId,createdAt:row.createdAt})),hasMore:rows.length>50};
  }
}
