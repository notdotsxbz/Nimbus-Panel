import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Global, Injectable, Module, Patch, Post, Req, Res, ServiceUnavailableException } from "@nestjs/common";
import { SkipThrottle } from "@nestjs/throttler";
import { InjectConnection } from "@nestjs/mongoose";
import { Connection } from "mongoose";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { env } from "../../config/env";
import { Public } from "../../common/public.decorator";
import { CurrentUser, Roles, type AuthUser } from "../../common/auth.decorators";
import { AuditModule } from "../audit/audit.module";
import { AuditService } from "../audit/audit.service";
import { IntegrationsModule } from "../integrations/integrations.module";
import { IntegrationsService } from "../integrations/integrations.service";
import { verifyCaptcha } from "../auth/captcha";
import { syncCloudflareProtection, CloudflareProtectionError } from "./cloudflare";

const COOKIE = "nimbus_clearance";
const TTL = 2 * 60 * 60 * 1000;
type State = {_id:string; enabled:boolean; epoch:string; edge:"active"|"disabled"|"pending"|"error"; updatedAt?:Date; updatedBy?:string; edgeError?:string};
const initial: State = {_id:"under-attack",enabled:false,epoch:"",edge:"disabled"};
const sign = (value: string) => createHmac("sha256", env.jwtSecret).update("nimbus-under-attack:" + value).digest("base64url");
export function issueClearance(epoch:string, now=Date.now()) { const value = epoch + "." + (now + TTL); return value + "." + sign(value); }
export function validClearance(cookie:string|undefined, epoch:string, now=Date.now()) {
  const value = cookie?.match(/(?:^|;\s*)nimbus_clearance=([A-Za-z0-9_.-]+)(?:;|$)/)?.[1];
  if (!value || value.length > 200) return false;
  const [generation, expiry, mac, ...extra] = value.split(".");
  if (extra.length || generation !== epoch || !/^\d+$/.test(expiry ?? "") || Number(expiry) <= now || Number(expiry) > now + TTL || !mac) return false;
  const expected = Buffer.from(sign(generation + "." + expiry)), actual = Buffer.from(mac);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
// These exact machine routes already independently authenticate scoped API keys or agent credentials.
export function machineRoute(method:string, path:string) {
  return (method==="POST" && path==="/api/v1/nodes/agent/enroll") ||
    (method==="PUT" && path==="/api/v1/nodes/agent/heartbeat") ||
    (method==="GET" && ["/api/v1/external/services","/api/v1/external/virtual-machines"].includes(path)) ||
    (method==="POST" && /^\/api\/v1\/external\/services\/[^/]+\/power\/[^/]+$/.test(path));
}
// Only the explicit Discord bot contract is eligible, never browser account-link
// endpoints or an arbitrary API path. The bridge controller still checks the
// credential, Discord link, resource ownership, permission and recent MFA.
export function discordMachineRoute(method:string, path:string) {
  const prefix="/api/v1/discord/";
  if(!path.startsWith(prefix))return false;
  const route=path.slice(prefix.length);
  if(method==="GET")return /^(?:account|profile|security(?:\/2fa)?|servers|activity|usage)$/.test(route) ||
    /^servers\/[^/]+\/(?:controlpanel|resources|connect|allocations|activity|console|files\/(?:list|read)|backups\/list|subdomains\/list|startup|players|plugins\/(?:list|search)|versions\/list)$/.test(route);
  if(method==="POST")return /^(?:account\/link\/consume|support\/tickets)$/.test(route) ||
    /^servers\/[^/]+\/(?:power|command|files\/(?:delete|upload)|backups\/(?:create|restore)|subdomains\/(?:create|delete)|plugins\/(?:install|remove)|versions\/set)$/.test(route);
  return method==="DELETE"&&route==="account/link";
}
function validBridgeCredential(auth:unknown, token:string|null) {
  if(!token||typeof auth!=="string"||auth.length>1024)return false;
  const hash=(value:string)=>createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(auth),hash("Bearer "+token));
}
@Injectable()
export class ProtectionService {
  private changing = false;
  constructor(@InjectConnection() private readonly db:Connection, private readonly integrations:IntegrationsService, private readonly audit:AuditService) {}
  private collection(){return this.db.collection<State>("platform_settings");}
  async state(){return await this.collection().findOne({_id:initial._id}) ?? initial;}
  async allowed(cookie?:string) {const state=await this.state();return !state.enabled || validClearance(cookie,state.epoch);}
  async status(cookie?:string) {
    const state=await this.state();
    const captcha=state.enabled ? await this.integrations.captchaCredentials() : null;
    return {enabled:state.enabled,verified:!state.enabled||validClearance(cookie,state.epoch),siteKey:captcha?.enabled ? captcha.siteKey : ""};
  }
  private async credentials(){return await this.integrations.cloudflareCredentials() ?? (env.cloudflareApiToken && env.cloudflareZoneId ? {token:env.cloudflareApiToken,zoneId:env.cloudflareZoneId}:null);}
  async adminStatus() {
    const [state, captcha, cf]=await Promise.all([this.state(),this.integrations.captchaCredentials(),this.credentials()]);
    return {enabled:state.enabled,edge:state.edge,edgeError:state.edgeError??"",ready:!!(captcha.enabled&&captcha.siteKey&&captcha.secret&&cf)};
  }
  async verify(token:unknown,res:Response) {
    const state=await this.state();
    if (!state.enabled) return {verified:true};
    const captcha=await this.integrations.captchaCredentials();
    if(!captcha.enabled||!captcha.siteKey||!captcha.secret)throw new ServiceUnavailableException("Security verification is unavailable. Contact the administrator.");
    await verifyCaptcha(token,"under-attack",fetch,captcha);
    const latest=await this.state();
    if(latest.enabled && latest.epoch!==state.epoch)throw new ConflictException("Protection settings changed; retry verification.");
    if(latest.enabled)res.cookie(COOKIE,issueClearance(state.epoch),{httpOnly:true,secure:new URL(env.webUrl).protocol==="https:",sameSite:"lax",path:"/",maxAge:TTL});
    return {verified:true};
  }
  async set(enabled:unknown,actor:AuthUser) {
    if(!["owner","admin"].includes(actor.role))throw new ForbiddenException("Administrator required");
    if(typeof enabled!=="boolean")throw new BadRequestException("enabled must be boolean");
    if(this.changing)throw new ConflictException("A protection change is already running");
    this.changing=true;
    try {
      const state=await this.state();
      if(state.enabled===enabled && state.edge===(enabled?"active":"disabled"))return this.adminStatus();
      const cf=await this.credentials();
      if(!cf)throw new BadRequestException("Connect Cloudflare with configuration rule write access first.");
      if(enabled){
        const captcha=await this.integrations.captchaCredentials();
        if(!captcha.enabled||!captcha.siteKey||!captcha.secret)throw new BadRequestException("Configure and enable Cloudflare Turnstile first.");
      }
      // Activate origin enforcement before the edge change; on edge failure keep it active.
      const epoch=state.enabled ? state.epoch : randomUUID();
      await this.collection().updateOne({_id:initial._id},{$set:{enabled:state.enabled||enabled,epoch,edge:"pending",edgeError:"",updatedAt:new Date(),updatedBy:actor.id}},{upsert:true});
      await this.audit.log({actorId:actor.id,action:enabled?"platform.protection.enable.requested":"platform.protection.disable.requested",sensitive:true});
      try {await syncCloudflareProtection(cf,new URL(env.webUrl).hostname,enabled);}
      catch (error) {
        const edgeError=error instanceof CloudflareProtectionError ? error.message : "Cloudflare request unavailable";
        await this.collection().updateOne({_id:initial._id},{$set:{edge:"error",edgeError}});
        await this.audit.log({actorId:actor.id,action:"platform.protection.edge.failed",sensitive:true});
        throw new ServiceUnavailableException("Cloudflare rule update failed. Origin protection remains active if enabled. Verify the token permissions and retry. "+edgeError);
      }
      await this.collection().updateOne({_id:initial._id},{$set:{enabled,edge:enabled?"active":"disabled",edgeError:"",epoch:enabled?epoch:randomUUID(),updatedAt:new Date(),updatedBy:actor.id}});
      await this.audit.log({actorId:actor.id,action:enabled?"platform.protection.enabled":"platform.protection.disabled",sensitive:true});
      return this.adminStatus();
    }finally{this.changing=false;}
  }
  middleware(){
    let windowStart=Date.now(), total=0; const clients=new Map<string,number>();
    return async(req:Request,res:Response,next:NextFunction)=>{
      try{
        const state=await this.state();
        if(!state.enabled){next();return;}
        res.setHeader("Cache-Control","private, no-store");
        const path=req.path; const method=req.method;
        if(Date.now()-windowStart>=60000){windowStart=Date.now();total=0;clients.clear();}
        const ip=req.ip??req.socket.remoteAddress??"unknown";
        const key=ip+(path==="/api/v1/protection/verify"?":challenge":"");
        const count=clients.get(key)??0;
        // Local Next status probes share loopback; the global limit still applies.
        const internalStatus=path==="/api/v1/protection/status"&&/^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(ip);
        const limit=path==="/api/v1/protection/verify"?12:240;
        if(total>=3000||(!internalStatus&&count>=limit)){res.setHeader("Retry-After","60");res.status(429).json({message:"Too many requests. Retry shortly."});return;}
        total++;if(!internalStatus)clients.set(key,count+1);
        const publicIntro=(method==="GET"||method==="HEAD")&&(path==="/api/v1/portal/intro"||/^\/api\/v1\/portal\/intro\/media\/(?:video|audio)\/[a-f0-9-]{36}$/.test(path));
        // Anonymous, read-only status is deliberately available during attack mode; the limits above still apply.
        const publicStatus=(method==="GET"||method==="HEAD")&&path==="/api/v1/operations/status";
        if(publicIntro||publicStatus||(method==="GET"&&path==="/api/v1/protection/status")||(method==="POST"&&path==="/api/v1/protection/verify")||machineRoute(method,path)||validClearance(req.headers.cookie,state.epoch)){next();return;}
        // Machine clients cannot complete Turnstile. Require the bridge's own
        // authentication before passing its narrowly scoped requests onward.
        const discordId=req.headers["x-discord-user-id"];
        const authorization=req.headers.authorization;
        if(discordMachineRoute(method,path)&&typeof discordId==="string"&&/^\d{17,20}$/.test(discordId)&&
          typeof authorization==="string"&&authorization.length<=1024&&authorization.startsWith("Bearer ")&&
          validBridgeCredential(authorization,await this.integrations.discordBridgeToken())){next();return;}
        res.status(403).json({code:"UNDER_ATTACK",message:"Complete the browser security verification."});
      }catch{res.status(503).json({message:"Panel security temporarily unavailable."});}
    };
  }
}
@Controller("protection")
export class ProtectionController {
  constructor(private readonly protection:ProtectionService){}
  @Public() @SkipThrottle() @Get("status") async status(@Req() req:Request,@Res({passthrough:true}) res:Response){res.setHeader("Cache-Control","private, no-store");return this.protection.status(req.headers.cookie);}
  @Public() @Post("verify") async verify(@Body() body:{token?:string},@Req() req:Request,@Res({passthrough:true}) res:Response){
    res.setHeader("Cache-Control","private, no-store");
    if(req.headers.origin!==new URL(env.webUrl).origin)throw new ForbiddenException("Invalid verification origin");
    return this.protection.verify(body?.token,res);
  }
  @Roles("owner","admin") @Get("admin") admin(){return this.protection.adminStatus();}
  @Roles("owner","admin") @Patch("admin") set(@Body() body:{enabled:boolean},@CurrentUser() actor:AuthUser){return this.protection.set(body?.enabled,actor);}
}
@Global()
@Module({imports:[IntegrationsModule,AuditModule],providers:[ProtectionService],controllers:[ProtectionController],exports:[ProtectionService]})
export class ProtectionModule {}
