import { Controller, Get, Query } from "@nestjs/common";
import { Roles } from "../../common/auth.decorators";
import { AuditService } from "./audit.service";

@Controller("audit")
@Roles("owner","admin")
export class AuditController {
  constructor(private readonly audit: AuditService) {}
  @Get("security")
  security(@Query("page") page?:string){return this.page(page,true); }
  @Get()
  list(@Query("page") page?:string){return this.page(page,false);}
  private async page(page:string|undefined,security:boolean){
    const n=Number(page??1);
    const safe=Number.isSafeInteger(n)&&n>=1&&n<=1000?n:1;
    const rows=await this.audit.find(security?{action:{$regex:"^(auth\\.(login\\.failed|mfa\\.failed|email-otp\\.settings)|users\\.(role|update|suspend|delete|password)|nodes\\.(credentials|delete|recycle|diagnostic)|services\\.(access|delegate)|backups\\.integrity\\.(corrupt|unavailable))"}}:{},51,(safe-1)*50);
    // Do not expose free-form diagnostic details, credentials or source IPs.
    return {items:rows.slice(0,50).map(row=>({_id:row._id,actorId:row.actorId,action:row.action,targetType:row.targetType,targetId:row.targetId,createdAt:row.createdAt})),hasMore:rows.length>50};
  }
}
