import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Headers, Injectable, Module, NotFoundException, Param, Post, Query, ServiceUnavailableException, UnauthorizedException, HttpException, HttpStatus } from "@nestjs/common";
import { InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Throttle } from "@nestjs/throttler";
import { Model, Types } from "mongoose";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { CurrentUser, type AuthUser } from "../../common/auth.decorators";
import { Public } from "../../common/public.decorator";
import { User, UserSchema } from "../users/user.schema";
import { ServicesModule } from "../services/services.module";
import { ServicesService } from "../services/services.service";
import { AuditModule } from "../audit/audit.module";
import { AuditService } from "../audit/audit.service";
import { MaintenanceService } from "../maintenance/maintenance.module";
import { TicketsModule } from "../tickets/tickets.module";
import { TicketsService } from "../tickets/tickets.service";
import { IntegrationsModule } from "../integrations/integrations.module";
import { IntegrationsService } from "../integrations/integrations.service";
import { NodesModule } from "../nodes/nodes.module";
import { NodesService } from "../nodes/nodes.service";
import { BackupsModule } from "../backups/backups.module";
import { BackupsService } from "../backups/backups.service";
import { DomainsModule } from "../domains/domains.module";
import { DomainsService } from "../domains/domains.service";
import { SoftwareModule } from "../software/software.module";
import { SoftwareService } from "../software/software.service";
import { parsePlayerList } from "../console-files/minecraft-players";
import { compatiblePluginVersions, pluginInstallDirectory, pluginLoader, validatedPluginFile } from "../console-files/minecraft-plugins.controller";

const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
const RECENT=10*60*1000;
@Schema({collection:"discord_panel_links"})
export class DiscordPanelLink {
  @Prop({type:Types.ObjectId,required:true,unique:true}) userId!:Types.ObjectId;
  @Prop({required:true,unique:true}) discordId!:string;
  @Prop({required:true}) tokenVersion!:number;
  @Prop({required:true}) verifiedAt!:Date;
  @Prop({default:false}) linked!:boolean;
  @Prop() codeHash?:string;
  @Prop() expiresAt?:Date;
}
const LinkSchema=SchemaFactory.createForClass(DiscordPanelLink);
LinkSchema.index({codeHash:1},{unique:true,sparse:true});
@Injectable()
export class DiscordBridge {
  constructor(@InjectModel(DiscordPanelLink.name) private readonly links:Model<DiscordPanelLink>,@InjectModel(User.name) private readonly users:Model<User>,private readonly services:ServicesService,private readonly audit:AuditService,private readonly maintenance:MaintenanceService,private readonly tickets:TicketsService,private readonly integrations:IntegrationsService,private readonly nodes:NodesService,private readonly backups:BackupsService,private readonly domains:DomainsService,private readonly software:SoftwareService){}
  private limitWindow=0;private readonly counts=new Map<string,number>();
  private limit(key:string,max:number){const now=Date.now();if(now-this.limitWindow>=60000){this.limitWindow=now;this.counts.clear();}const n=this.counts.get(key)??0;if(n>=max||(!this.counts.has(key)&&this.counts.size>=10000))throw new HttpException("Discord bridge rate limit",HttpStatus.TOO_MANY_REQUESTS);this.counts.set(key,n+1);}
  private async bridgeToken(){return this.integrations?.discordBridgeToken ? this.integrations.discordBridgeToken() : (process.env.PANEL_BRIDGE_TOKEN??"");}
  async configured(){return Boolean(await this.bridgeToken());}
  async authenticate(auth:unknown,discordId:unknown){
    const token=await this.bridgeToken();
    if(!token)throw new ServiceUnavailableException("Discord bridge not configured");
    if(typeof auth!=="string"||auth.length>1024||!timingSafeEqual(Buffer.from(digest(auth)),Buffer.from(digest("Bearer "+token))))throw new UnauthorizedException("Invalid bridge credential");
    if(typeof discordId!=="string"||!/^\d{17,20}$/.test(discordId))throw new BadRequestException("Invalid Discord identity");
    this.limit("discord:"+discordId,30);
    return discordId;
  }
  private async user(id:Types.ObjectId|string){
    const u=await this.users.findById(id).select("+discordMfaId +tokenVersion");
    if(!u||u.role!=="customer"||u.suspended||u.deletedAt||u.mustChangePassword||u.registrationEmailOtpPending||!u.discordMfaId)throw new ForbiddenException("Customer Discord verification required");
    await this.maintenance.assertAccess(u.role);return u;
  }
  async generate(actor:AuthUser){
    if(!(await this.configured()))throw new ServiceUnavailableException("Discord bridge not configured");
    const u=await this.user(actor.id);
    const now=Date.now(),verifiedAt=new Date((actor.sessionIssuedAt??0)*1000);
    if(!actor.discordMfaVerified||actor.sessionTokenVersion!==(u.tokenVersion??0)||now-verifiedAt.getTime()>RECENT||verifiedAt.getTime()>now)throw new ForbiddenException("Sign in with Discord 2FA again before linking");
    const code=randomBytes(24).toString("base64url"),expiresAt=new Date(now+300000);
    try{
      await this.links.updateOne({userId:u._id},{$set:{discordId:u.discordMfaId,tokenVersion:u.tokenVersion??0,verifiedAt,linked:false,codeHash:digest(code),expiresAt}},{upsert:true});
    }catch(err){if((err as {code?:number}).code===11000)throw new ConflictException("This Discord account is already linked to another Nimbus account");throw err;}
    await this.audit.log({actorId:actor.id,action:"discord.bridge.link.requested",sensitive:true});
    return {code,expiresAt};
  }
  async panelStatus(actor:AuthUser){
    const link=await this.links.findOne({userId:new Types.ObjectId(actor.id)});
    return {configured:await this.configured(),linked:!!link?.linked&&actor.sessionTokenVersion===link.tokenVersion};
  }
  async panelUnlink(actor:AuthUser){
    await this.links.deleteOne({userId:new Types.ObjectId(actor.id)});
    await this.audit.log({actorId:actor.id,action:"discord.bridge.unlink",sensitive:true});
    return {ok:true};
  }
  async consume(discordId:string,code:unknown){
    if(typeof code!=="string"||!/^[-_A-Za-z0-9]{32}$/.test(code))throw new ConflictException("Invalid link code");
    const filter={discordId,linked:false,codeHash:digest(code),expiresAt:{$gt:new Date()}};
    const row=await this.links.findOne(filter);
    if(!row)throw new ConflictException("Expired, invalid or used link code");
    const u=await this.user(row.userId);
    if(u.discordMfaId!==discordId||(u.tokenVersion??0)!==row.tokenVersion||Date.now()-row.verifiedAt.getTime()>RECENT)throw new ForbiddenException("Panel verification expired");
    const changed=await this.links.findOneAndUpdate({...filter,_id:row._id,tokenVersion:row.tokenVersion},{$set:{linked:true},$unset:{codeHash:"",expiresAt:""}},{new:true});
    if(!changed)throw new ConflictException("Link code already used");
    await this.audit.log({actorId:String(u._id),action:"discord.bridge.linked",sensitive:true});
    return {message:"Nimbus account linked",data:{username:u.username,linked:true}};
  }
  private async actor(discordId:string,recent=false){
    const row=await this.links.findOne({discordId,linked:true});
    if(!row)throw new ForbiddenException("Link your account in Nimbus first");
    const u=await this.user(row.userId);
    if(u.discordMfaId!==discordId||(u.tokenVersion??0)!==row.tokenVersion)throw new ForbiddenException("Account link revoked; sign in and link again");
    if(recent&&Date.now()-row.verifiedAt.getTime()>RECENT)throw new ForbiddenException("Refresh Discord link after signing in with 2FA");
    return {actor:{id:String(u._id),email:u.email,username:u.username,role:"customer" as const},verifiedAt:row.verifiedAt,user:u};
  }
  async account(discordId:string){
    const {actor,verifiedAt}=await this.actor(discordId);
    return {data:{username:actor.username,linked:true,enabled:true,two_factor_enabled:true,verified:Date.now()-verifiedAt.getTime()<=RECENT,verified_at:verifiedAt.toISOString()}};
  }
  async unlink(discordId:string){const {actor}=await this.actor(discordId);return this.panelUnlink(actor);}
  private summary(s:{_id:unknown;name:string;type:string;status:string;runtimeStatus?:string;ramMb:number;diskGb:number;cpuPercent:number;expiresAt?:Date}){
    return {id:s.name,name:s.name,type:s.type,status:s.runtimeStatus??s.status,limits:{memory:s.ramMb+" MB",disk:s.diskGb+" GB",cpu:s.cpuPercent+"%"},expires_at:s.expiresAt??null};
  }
  async list(discordId:string){const {actor}=await this.actor(discordId);const visible=await this.services.listFor(actor,{},"overview");const ids=new Set(visible.map(s=>String(s._id)));return {servers:(await this.services.listLive(actor)).filter(s=>ids.has(String(s._id))).map(s=>this.summary(s))};}
  private async owned(idOrName:string,actor:AuthUser,permission:"overview"|"power"|"files"|"console"|"logs"|"players"|"plugins"|"backups"|"software"="overview"):Promise<string>{
    const value=idOrName.trim();
    if(!value||value.length>100||/[\u0000-\u001f\u007f]/.test(value))throw new NotFoundException("Service not found");
    let serviceId=value;
    if(!/^[a-f0-9]{24}$/i.test(value)){
      const matches=(await this.services.listFor(actor,{},permission)).filter(s=>s.name.normalize("NFKC").toLocaleLowerCase()===value.normalize("NFKC").toLocaleLowerCase());
      if(!matches.length)throw new NotFoundException("Service not found");
      if(matches.length>1)throw new ConflictException("More than one of your services has this name. Rename services so each name is unique.");
      serviceId=String(matches[0]._id);
    }
    await this.services.get(serviceId,actor,permission);
    return serviceId;
  }
  async control(discordId:string,id:string){const {actor}=await this.actor(discordId);const serviceId=await this.owned(id,actor,"overview");return {data:this.summary(await this.services.getLive(serviceId,actor))};}
  async telemetry(discordId:string,id:string,kind:string){
    const {actor}=await this.actor(discordId);const serviceId=await this.owned(id,actor,"overview");
    const x=await this.services.telemetry(serviceId,actor);
    return {data:kind==="resources"?{metrics:x.metrics??"Unavailable"}:{addresses:x.allocations.map(a=>({host:a.host,port:a.port,protocol:a.protocol,published:a.published}))}};
  }
  async activity(discordId:string,id:string){
    const {actor}=await this.actor(discordId);const serviceId=await this.owned(id,actor,"logs");const s=await this.services.get(serviceId,actor,"logs");
    return {data:{activity:s.activity.slice(-10).map(a=>({at:a.at,action:a.action,ok:a.ok}))}};
  }
  async power(discordId:string,id:string,body:{action?:unknown;confirm?:unknown}){
    const {actor}=await this.actor(discordId,true);
    const action=body?.action;
    if(action!=="start"&&action!=="stop"&&action!=="restart")throw new NotFoundException("Unsupported power action");
    if(action==="stop"&&body.confirm!==true)throw new BadRequestException("Confirm stop first");
    const serviceId=await this.owned(id,actor,"power");
    this.limit("power:"+serviceId,6);
    const result=await this.services.power(serviceId,action,actor);
    await this.audit.log({actorId:actor.id,action:"discord.bridge.power."+action,targetId:serviceId,targetType:"service",sensitive:true});
    return {data:{id,status:result.status}};
  }
  async support(discordId:string,body:{subject?:unknown;body?:unknown;message?:unknown;priority?:unknown}){
    const {actor}=await this.actor(discordId,true);
    const ticket=await this.tickets.create(actor.id,actor.role,{subject:body?.subject,body:body?.body??body?.message,priority:body?.priority,aiConsent:false});
    return {data:{id:String(ticket._id),status:ticket.status}};
  }
}
@Controller("discord-link")
class LinkController {
  constructor(private readonly bridge:DiscordBridge){}
  @Get() status(@CurrentUser() user:AuthUser){return this.bridge.panelStatus(user);}
  @Post() @Throttle({default:{ttl:60000,limit:3}}) generate(@CurrentUser() user:AuthUser){return this.bridge.generate(user);}
  @Delete() unlink(@CurrentUser() user:AuthUser){return this.bridge.panelUnlink(user);}
}
@Public()
@Controller("discord")
@Throttle({default:{ttl:60000,limit:60}})
class BridgeController {
  constructor(private readonly bridge:DiscordBridge){}
  private async id(auth:string,id:string){return this.bridge.authenticate(auth,id);}
  @Post("account/link/consume") async consume(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Body() b:{code?:unknown}){return this.bridge.consume(await this.id(a,d),b?.code);}
  @Get(["account","profile","security","security/2fa"]) async account(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string){return this.bridge.account(await this.id(a,d));}
  @Delete("account/link") async unlink(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string){return this.bridge.unlink(await this.id(a,d));}
  @Get("servers") async list(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string){return this.bridge.list(await this.id(a,d));}
  @Get("servers/:id/controlpanel") async control(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.control(await this.id(a,d),id);}
  @Get("servers/:id/resources") async resources(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.telemetry(await this.id(a,d),id,"resources");}
  @Get(["servers/:id/connect","servers/:id/allocations"]) async addresses(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.telemetry(await this.id(a,d),id,"addresses");}
  @Get("servers/:id/activity") async activity(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.activity(await this.id(a,d),id);}
  @Post("servers/:id/power") @Throttle({default:{ttl:60000,limit:10}}) async power(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string,@Body() b:{action?:unknown;confirm?:unknown}){return this.bridge.power(await this.id(a,d),id,b);}
  @Post("support/tickets") @Throttle({default:{ttl:60000,limit:5}}) async support(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Body() b:{subject?:unknown;body?:unknown;message?:unknown;priority?:unknown}){return this.bridge.support(await this.id(a,d),b);}
}
@Module({imports:[MongooseModule.forFeature([{name:DiscordPanelLink.name,schema:LinkSchema},{name:User.name,schema:UserSchema}]),ServicesModule,AuditModule,TicketsModule,IntegrationsModule],controllers:[LinkController,BridgeController],providers:[DiscordBridge]})
export class DiscordBridgeModule{}
