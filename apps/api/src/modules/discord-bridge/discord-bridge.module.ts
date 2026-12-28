import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Headers, Injectable, Module, NotFoundException, Param, Post, Query, Req, ServiceUnavailableException, UnauthorizedException, HttpException, HttpStatus } from "@nestjs/common";
import { InjectModel, MongooseModule, Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Throttle } from "@nestjs/throttler";
import { Model, Types } from "mongoose";
import type { Request } from "express";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import axios from "axios";
import { rankPluginHits } from "../../common/elastic-search";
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
    if(!u||u.role!=="customer"||u.suspended||u.deletedAt||u.mustChangePassword||u.registrationEmailOtpPending||!u.discordMfaId)throw new ForbiddenException({code:"discord_account_ineligible",message:"Customer Discord verification required"});
    await this.maintenance.assertAccess(u.role);return u;
  }
  async generate(actor:AuthUser){
    if(!(await this.configured()))throw new ServiceUnavailableException("Discord bridge not configured");
    const u=await this.user(actor.id);
    const now=Date.now(),verifiedAt=new Date((actor.sessionIssuedAt??0)*1000);
    if(!actor.discordMfaVerified||actor.sessionTokenVersion!==(u.tokenVersion??0)||now-verifiedAt.getTime()>RECENT||verifiedAt.getTime()>now)throw new ForbiddenException({code:"discord_reverification_required",message:"Sign in with Discord 2FA again before linking"});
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
    if(u.discordMfaId!==discordId||(u.tokenVersion??0)!==row.tokenVersion||Date.now()-row.verifiedAt.getTime()>RECENT)throw new ForbiddenException({code:"discord_reverification_required",message:"Panel verification expired"});
    const changed=await this.links.findOneAndUpdate({...filter,_id:row._id,tokenVersion:row.tokenVersion},{$set:{linked:true},$unset:{codeHash:"",expiresAt:""}},{new:true});
    if(!changed)throw new ConflictException("Link code already used");
    await this.audit.log({actorId:String(u._id),action:"discord.bridge.linked",sensitive:true});
    return {message:"Nimbus account linked",data:{username:u.username,linked:true}};
  }
  private async actor(discordId:string,recent=false){
    const row=await this.links.findOne({discordId,linked:true});
    if(!row)throw new ForbiddenException({code:"discord_link_required",message:"Link your account in Nimbus first"});
    const u=await this.user(row.userId);
    if(u.discordMfaId!==discordId||(u.tokenVersion??0)!==row.tokenVersion)throw new ForbiddenException({code:"discord_link_revoked",message:"Account link revoked; sign in and link again"});
    if(recent&&Date.now()-row.verifiedAt.getTime()>RECENT)throw new ForbiddenException({code:"discord_reverification_required",message:"Refresh Discord link after signing in with 2FA"});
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
  private async owned(idOrName:string,actor:AuthUser,permission:"overview"|"power"|"files"|"console"|"logs"|"players"|"plugins"|"backups"|"software"|"properties"="overview"):Promise<string>{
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
  private outputText(value:unknown,max=7000):string{
    const raw=typeof value==="string"?value:Array.isArray(value)?value.join("\n"):JSON.stringify(value??"");
    return raw.replace(/\x1b\[[0-9;]*m/g,"").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g,"").slice(0,max);
  }
  private safeFilePath(value:unknown):string{
    if(typeof value!=="string"||value.length>1024||value.includes("\\")||/[\x00-\x1f\x7f]/.test(value))throw new BadRequestException("Invalid file path");
    const raw=value.trim().replace(/^\/+|\/+$/g,"");
    if(raw===""||raw===".")return "/";
    const parts=raw?raw.split("/").filter(Boolean):[];
    if(parts.some(part=>part===".."||part==="."))throw new BadRequestException("Parent-directory traversal is not allowed");
    return "/"+parts.join("/");
  }
  private async serviceNode(service:{nodeId:unknown}){
    return this.nodes.get(String((service.nodeId as {_id?:unknown})?._id??service.nodeId));
  }
  async command(discordId:string,id:string,body:{command?:unknown}){
    const {actor}=await this.actor(discordId,true);
    const serviceId=await this.owned(id,actor,"console");
    const service=await this.services.get(serviceId,actor,"console");
    const command=body?.command;
    if(typeof command!=="string"||!command.trim()||command.length>500||/[\r\n\x00]/.test(command))throw new BadRequestException("Console command must be 1–500 characters with no line breaks");
    const node=await this.serviceNode(service);
    const result=await this.nodes.agentCall(node,"/exec/"+serviceId,{command:command.trim(),minecraft:service.type==="minecraft"});
    if(result?.error)throw new BadRequestException(this.outputText(result.lines||"Console command failed",1000));
    await this.audit.log({actorId:actor.id,action:"discord.bridge.console.exec",targetId:serviceId,detail:command.trim().slice(0,120),sensitive:true});
    return {data:{server:service.name,output:this.outputText(result?.lines??result,7000)}};
  }
  async console(discordId:string,id:string,tail=200){
    const {actor}=await this.actor(discordId);
    const serviceId=await this.owned(id,actor,"logs");
    const service=await this.services.get(serviceId,actor,"logs");
    const count=Number.isInteger(tail)?Math.max(1,Math.min(1000,tail)):200;
    const node=await this.serviceNode(service);
    const result=await this.nodes.agentCall(node,"/logs/"+serviceId+"?tail="+count,undefined,"GET");
    return {data:{server:service.name,output:this.outputText(result?.lines??result,7000)}};
  }
  async files(discordId:string,id:string,body:{action?:unknown;path?:unknown;confirm?:unknown}){
    const action=body?.action;
    const {actor}=await this.actor(discordId,action==="delete");
    const serviceId=await this.owned(id,actor,"files");
    const service=await this.services.get(serviceId,actor,"files");
    if(action!=="list"&&action!=="read"&&action!=="delete")throw new NotFoundException("Unsupported file action");
    const path=this.safeFilePath(body?.path??".");
    if(action==="delete"&&body?.confirm!==true)throw new BadRequestException("Confirm file deletion first");
    const node=await this.serviceNode(service);
    const route=action==="list"?"list":action==="read"?"read":"delete";
    const result=await this.nodes.agentCall(node,"/files/"+serviceId+"/"+route+"?path="+encodeURIComponent(path),action==="delete"?{}:undefined,action==="delete"?"POST":"GET");
    if(action==="delete")await this.audit.log({actorId:actor.id,action:"discord.bridge.files.delete",targetId:serviceId,detail:path,sensitive:true});
    if(action==="read")return {data:{path,content:this.outputText(result?.content??result,12000)}};
    return {data:result};
  }
  async uploadStream(discordId:string,id:string,filename:unknown,destination:unknown,request:Request){
    const {actor}=await this.actor(discordId,true);
    const serviceId=await this.owned(id,actor,"files");
    const service=await this.services.get(serviceId,actor,"files");
    if(typeof filename!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_. -]{0,127}$/.test(filename)||filename==="."||filename===".."||/[. ]$/.test(filename))throw new BadRequestException("Invalid upload filename");
    const directory=this.safeFilePath(destination??".");
    const contentType=request.headers["content-type"];
    const size=Number(request.headers["content-length"]);
    if(contentType!=="application/octet-stream"||!Number.isSafeInteger(size)||size<1||size>8*1024*1024)throw new BadRequestException("Upload must be binary and no larger than 8 MiB");
    const target=(directory==="/"?"":directory)+"/"+filename;
    const node=await this.serviceNode(service);
    const result=await this.nodes.uploadServiceFile(node,serviceId,target,request,size);
    await this.audit.log({actorId:actor.id,action:"discord.bridge.files.upload",targetId:serviceId,detail:target,sensitive:true});
    return {data:{server:service.name,path:target,result}};
  }
  async upload(discordId:string,id:string,body:{filename?:unknown;destination?:unknown;contentBase64?:unknown}){
    const {actor}=await this.actor(discordId,true);
    const serviceId=await this.owned(id,actor,"files");
    const service=await this.services.get(serviceId,actor,"files");
    const filename=body?.filename;
    const encoded=body?.contentBase64;
    if(typeof filename!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_. -]{0,127}$/.test(filename)||filename==="."||filename===".."||/[. ]$/.test(filename))throw new BadRequestException("Invalid upload filename");
    if(typeof encoded!=="string"||encoded.length>Math.ceil(8*1024*1024*4/3)+8||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))throw new BadRequestException("Invalid or oversized upload data (maximum 8 MiB)");
    const data=Buffer.from(encoded,"base64");
    if(!data.length||data.length>8*1024*1024||data.toString("base64")!==encoded)throw new BadRequestException("Invalid or oversized upload data (maximum 8 MiB)");
    const directory=this.safeFilePath(body?.destination??".");
    const target=(directory==="/"?"":directory)+"/"+filename;
    const node=await this.serviceNode(service);
    const result=await this.nodes.uploadServiceFile(node,serviceId,target,data,data.length);
    await this.audit.log({actorId:actor.id,action:"discord.bridge.files.upload",targetId:serviceId,detail:target,sensitive:true});
    return {data:{server:service.name,path:target,result}};
  }
  async backupsAction(discordId:string,id:string,body:{action?:unknown;backupId?:unknown;confirm?:unknown}){
    const {actor}=await this.actor(discordId);
    const serviceId=await this.owned(id,actor,"backups");
    const action=body?.action;
    if(action==="list"){
      const rows=await this.backups.list(actor,serviceId);
      return {data:{backups:rows.map((row:any)=>({id:String(row._id),status:row.status,destination:row.destination,sizeBytes:row.sizeBytes??null,createdAt:row.createdAt??null,completedAt:row.completedAt??null}))}};
    }
    if(action==="create"){
      const fresh=await this.actor(discordId,true);
      const row=await this.backups.create(serviceId,fresh.actor,"manual","local");
      await this.audit.log({actorId:actor.id,action:"discord.bridge.backup.create",targetId:serviceId,sensitive:true});
      return {data:{id:String(row._id),status:row.status,destination:row.destination,sizeBytes:row.sizeBytes??null}};
    }
    if(action==="restore"){
      if(body?.confirm!==true||typeof body.backupId!=="string"||!/^[a-f0-9]{24}$/i.test(body.backupId))throw new BadRequestException("Restore requires a valid backup ID and confirm:true");
      await this.actor(discordId,true);
      const rows=await this.backups.list(actor,serviceId);
      const backup=rows.find((row:any)=>String(row._id)===body.backupId);
      if(!backup)throw new NotFoundException("Backup not found for this server");
      const result=await this.backups.restore(body.backupId,actor);
      await this.audit.log({actorId:actor.id,action:"discord.bridge.backup.restore",targetId:body.backupId,sensitive:true});
      return {data:result};
    }
    throw new NotFoundException("Unsupported backup action");
  }
  async players(discordId:string,id:string){
    const {actor}=await this.actor(discordId);
    const serviceId=await this.owned(id,actor,"players");
    const service=await this.services.get(serviceId,actor,"players");
    if(service.type!=="minecraft")throw new BadRequestException("Player status is available only for Minecraft servers");
    const node=await this.serviceNode(service);
    const result=await this.nodes.agentCall(node,"/exec/"+serviceId,{command:"list",minecraft:true});
    if(result?.error||!Array.isArray(result?.lines))throw new BadRequestException("Minecraft player list is unavailable for this server");
    let parsed;
    try{parsed=parsePlayerList(result.lines.join("\n"));}catch{throw new BadRequestException("This Minecraft software does not provide a supported player list");}
    return {data:{server:service.name,...parsed}};
  }
  async subdomains(discordId:string,id:string,body:{action?:unknown;hostname?:unknown;confirm?:unknown}){
    const action=body?.action??"list";
    const {actor}=await this.actor(discordId,action==="create"||action==="delete");
    const serviceId=await this.owned(id,actor,"properties");
    const service=await this.services.get(serviceId,actor,"properties");
    const domains=await this.domains.listFor(actor);
    const assigned=domains.filter((domain:any)=>String(domain.serviceId??"")===serviceId);
    if(action==="list")return {data:{domains:assigned.map((domain:any)=>({id:String(domain._id),hostname:domain.hostname,verification:domain.verification,ssl:domain.ssl?.status??"unknown"}))}};
    if(action==="create"){
      if(!["minecraft","website","backend","discord"].includes(service.type))throw new BadRequestException("Nimbus subdomains are not available for this service type");
      const row=await this.domains.createSubdomain(actor.username,service.type,serviceId,actor.id);
      return {data:{hostname:row.hostname,verification:row.verification,ssl:row.ssl?.status??"pending"}};
    }
    if(action==="delete"){
      if(body?.confirm!==true)throw new BadRequestException("Confirm subdomain deletion first");
      const hostname=typeof body?.hostname==="string"?body.hostname.trim():"";
      if(!hostname)throw new BadRequestException("Enter the exact hostname to remove");
      const row=assigned.find((domain:any)=>domain.hostname.toLowerCase()===hostname.toLowerCase());
      if(!row)throw new NotFoundException("That domain is not assigned to this server");
      return {data:await this.domains.remove(String(row._id),actor)};
    }
    throw new NotFoundException("Unsupported subdomain action");
  }
  async startup(discordId:string,id:string){
    const {actor}=await this.actor(discordId);
    const serviceId=await this.owned(id,actor,"properties");
    const service=await this.services.get(serviceId,actor,"properties");
    const envVars=service.envVars instanceof Map?Array.from(service.envVars.keys()):Object.keys((service.envVars??{}) as Record<string,unknown>);
    return {data:{server:service.name,command:service.startupCommand??[],environmentVariableNames:envVars}};
  }
  async versions(discordId:string,id:string,body:{action?:unknown;version?:unknown;confirm?:unknown}){
    const {actor}=await this.actor(discordId,body?.action==="set");
    const serviceId=await this.owned(id,actor,"software");
    const current=await this.software.customerOptions(serviceId,actor);
    if(body?.action==="list"){
      return {data:{server:(await this.services.get(serviceId,actor,"software")).name,currentSoftware:current.currentSoftware,currentVersion:current.currentVersion,options:current.options.map((item:any)=>({name:item.software.name,identifier:item.software.identifier,versions:item.versions.map((version:any)=>version.version)}))}};
    }
    if(body?.action!=="set"||typeof body.version!=="string"||!body.version||body.version.length>100||body.confirm!==true)throw new BadRequestException("Changing version requires an exact version and confirm:true");
    if(current.serviceType!=="minecraft")throw new BadRequestException("Discord version changes currently support Minecraft services only");
    const option=current.options.find((item:any)=>item.software.identifier===current.currentSoftware);
    if(!option?.software?.id)throw new BadRequestException("Current software does not have a verified customer version adapter");
    const version=await this.software.resolveMinecraftVersion(String(option.software.id),body.version,actor,serviceId);
    const result=await this.software.changeServiceSoftware(serviceId,String(option.software.id),String(version._id),actor);
    return {data:{status:result.status,requestedVersion:body.version,operationId:String(result._id??"")}};
  }
  async plugins(discordId:string,id:string,body:{action?:unknown;plugin?:unknown;versionId?:unknown;confirm?:unknown;query?:unknown}){
    const {actor}=await this.actor(discordId,body?.action==="install"||body?.action==="remove");
    const serviceId=await this.owned(id,actor,"plugins").catch(error=>{
      if(error instanceof ForbiddenException)throw new ForbiddenException({code:"discord_plugin_permission_denied",message:"Plugin permission required"});
      throw error;
    });
    const service=await this.services.get(serviceId,actor,"plugins").catch(error=>{
      if(error instanceof ForbiddenException)throw new ForbiddenException({code:"discord_plugin_permission_denied",message:"Plugin permission required"});
      throw error;
    });
    const loader=pluginLoader(service.software??"");
    if(service.type!=="minecraft"||!loader||!service.softwareVersion)throw new BadRequestException("Select a supported Minecraft plugin/mod software version in the panel first");
    const directory=pluginInstallDirectory(loader);
    const node=await this.serviceNode(service);
    const action=body?.action;
    if(action==="list"){
      const result=await this.nodes.agentCall(node,"/files/"+serviceId+"/list?path="+encodeURIComponent(directory),undefined,"GET");
      const entries=Array.isArray(result?.entries)?result.entries:[];
      if(!Array.isArray(result?.entries))throw new HttpException({code:"plugin_upload_failed",message:"The node did not return a plugin directory listing"},502);
      return {data:{server:service.name,files:{entries:entries.slice(0,100).map((entry:any)=>({name:entry.name,type:entry.type,size:entry.size,modTime:entry.modTime})),total:entries.length}}};
    }
    if(action==="search"){
      const query=typeof body.query==="string"?body.query.trim().slice(0,100):"";
      if(!query)throw new BadRequestException("Enter a plugin or mod search term");
      const url=new URL("https://api.modrinth.com/v2/search");
      url.searchParams.set("query",query);
      url.searchParams.set("limit","10");
      url.searchParams.set("facets",JSON.stringify([directory==="/mods/"?["project_type:mod"]:["project_type:plugin","project_type:mod"],["categories:"+loader],["versions:"+service.softwareVersion],["server_side:required","server_side:optional"]]));
      const token=await this.integrations.modrinthToken();
      const response=await fetch(url,{headers:{"User-Agent":"Nimbus-Panel/1.0",...(token?{Authorization:token}:{})},redirect:"error",signal:AbortSignal.timeout(15000)});
      if(!response.ok)throw new ServiceUnavailableException("Modrinth search is unavailable");
      const data=await response.json() as {hits?:any[];total_hits?:number};
      let hits = await rankPluginHits(Array.isArray(data.hits)?data.hits.slice(0,10):[], query);
      let total=data.total_hits??0;
      // Keep all compatibility facets; only expand the bounded popular candidate set on a miss.
      if(total===0 && hits.length===0){
        try{
          url.searchParams.set("query","");
          url.searchParams.set("limit","100");
          url.searchParams.set("index","downloads");
          const popular=await fetch(url,{headers:{"User-Agent":"Nimbus-Panel/1.0",...(token?{Authorization:token}:{})},redirect:"error",signal:AbortSignal.timeout(5000)});
          if(popular.ok){
            const body=await popular.json() as {hits?:any[]};
            const matched=await rankPluginHits(Array.isArray(body.hits)?body.hits.slice(0,100):[],query,false);
            total=matched.length;hits=matched.slice(0,10);
          }
        }catch{ /* Preserve the original valid empty result. */ }
      }
      return {data:{total,hits:hits.map(hit=>({projectId:hit.project_id,slug:hit.slug,title:hit.title,description:hit.description,downloads:hit.downloads,icon:hit.icon_url}))}};
    }
    if(action==="install"){
      const requested=typeof body.plugin==="string"?body.plugin.trim():"";
      if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(requested)||(body.versionId!=null&&(typeof body.versionId!=="string"||!/^[A-Za-z0-9]{1,32}$/.test(body.versionId))))throw new BadRequestException("Enter a Modrinth project ID or slug and an optional exact version ID");
      const unavailable=(status:string)=>status==="suspended"||["installing","updating"].includes(status);
      if(unavailable(service.status)||service.deletionPending)throw new HttpException({code:"plugin_service_changed",message:"Server unavailable for installation"},409);
      this.limit("plugins.install:"+serviceId,4);
      const token=await this.integrations.modrinthToken();
      const catalog=async(path:string,params?:Record<string,string>)=>{
        try {
          return (await axios.get("https://api.modrinth.com/v2"+path,{params,headers:{"User-Agent":"Nimbus-Panel/1.0",...(token?{Authorization:token}:{})},timeout:15000,maxRedirects:0,maxContentLength:5*1024*1024})).data;
        } catch(error) {
          if(axios.isAxiosError(error)&&error.response?.status===404)throw new HttpException({code:"plugin_not_found",message:"Modrinth project not found"},404);
          throw new HttpException({code:"plugin_catalog_unavailable",message:"Modrinth catalog unavailable"},503);
        }
      };
      const project=await catalog("/project/"+requested);
      const projectId=project?.id;
      if(typeof projectId!=="string"||!/^[A-Za-z0-9]{1,32}$/.test(projectId)||
         !(directory==="/mods/"?["mod"]:["plugin","mod"]).includes(project?.project_type)||
         !["required","optional"].includes(project?.server_side))throw new HttpException({code:"plugin_incompatible",message:"No compatible server project"},400);
      const rows=await catalog("/project/"+projectId+"/version",{loaders:JSON.stringify([loader]),game_versions:JSON.stringify([service.softwareVersion])});
      const compatible=compatiblePluginVersions(rows,projectId,service.softwareVersion,loader);
      const version=typeof body.versionId==="string"?compatible.find((item:any)=>item.id===body.versionId):compatible[0];
      if(!version)throw new HttpException({code:"plugin_incompatible",message:"No verified compatible release was found"},400);
      const file=validatedPluginFile(version,projectId,service.softwareVersion,loader);
      let data:Buffer;
      try {
        data=Buffer.from((await axios.get(file.url,{responseType:"arraybuffer",timeout:120000,maxRedirects:0,maxContentLength:file.size,headers:{"User-Agent":"Nimbus-Panel/1.0"}})).data);
        if(data.length!==file.size||createHash("sha512").update(data).digest("hex")!==file.hashes.sha512.toLowerCase())throw new Error("Checksum mismatch");
      } catch {throw new HttpException({code:"plugin_download_failed",message:"Plugin download could not be verified"},502);}
      const refreshed=await this.actor(discordId,true);
      if(refreshed.actor.id!==actor.id)throw new ForbiddenException({code:"discord_link_revoked",message:"Account link changed"});
      const latest=await this.services.get(serviceId,refreshed.actor,"plugins").catch(error=>{
        if(error instanceof ForbiddenException)throw new ForbiddenException({code:"discord_plugin_permission_denied",message:"Plugin permission required"});
        throw error;
      });
      if(latest.software!==service.software||latest.softwareVersion!==service.softwareVersion||String(latest.nodeId)!==String(service.nodeId)||latest.type!=="minecraft"||unavailable(latest.status)||latest.deletionPending)throw new HttpException({code:"plugin_service_changed",message:"Server changed during download"},409);
      try {await this.nodes.uploadServiceFile(node,serviceId,directory+file.filename,data,data.length);}
      catch {throw new HttpException({code:"plugin_upload_failed",message:"Hosting node could not save plugin"},502);}
      await this.audit.log({actorId:actor.id,action:"discord.bridge.plugins.install",targetId:serviceId,detail:file.filename,sensitive:true});
      return {data:{filename:file.filename,version:version.version_number,software:service.software,gameVersion:service.softwareVersion,restartRequired:true}};
    }
    if(action==="remove"){
      const filename=body.plugin;
      if(body.confirm!==true||typeof filename!=="string"||!/^[A-Za-z0-9][A-Za-z0-9_.+()-]{0,199}\.jar$/i.test(filename))throw new BadRequestException("Removing a plugin requires an exact JAR filename and confirm:true");
      const result=await this.nodes.agentCall(node,"/files/"+serviceId+"/delete?path="+encodeURIComponent(directory+filename),{});
      await this.audit.log({actorId:actor.id,action:"discord.bridge.plugins.remove",targetId:serviceId,detail:filename,sensitive:true});
      return {data:{removed:filename,result}};
    }
    throw new NotFoundException("Unsupported plugin action");
  }
  async accountActivity(discordId:string){
    const {actor}=await this.actor(discordId);
    const services=await this.services.listFor(actor,{},"logs");
    const activity=services.flatMap((service:any)=>(service.activity??[]).map((item:any)=>({server:service.name,at:item.at,action:item.action,ok:item.ok,detail:typeof item.detail==="string"?item.detail.slice(0,160):undefined})))
      .sort((a:any,b:any)=>new Date(b.at??0).getTime()-new Date(a.at??0).getTime()).slice(0,20);
    return {data:{activity}};
  }
  async usage(discordId:string){
    const {actor}=await this.actor(discordId);
    const services=await this.services.listFor(actor,{},"overview");
    const sum=(key:"cpuPercent"|"ramMb"|"diskGb")=>services.reduce((total:any,service:any)=>total+(Number.isFinite(Number(service[key]))?Number(service[key]):0),0);
    return {data:{serviceCount:services.length,resources:{cpuPercentAllocated:sum("cpuPercent"),memoryAllocatedMb:sum("ramMb"),diskAllocatedGb:sum("diskGb")},byStatus:services.reduce((out:any,service:any)=>{const status=String(service.status??"unknown");out[status]=(out[status]??0)+1;return out;},{})}};
  }
  async profile(discordId:string){
    const {actor}=await this.actor(discordId);
    const services=await this.services.listFor(actor,{},"overview");
    return {data:{username:actor.username,email:actor.email,linked:true,serviceCount:services.length}};
  }
  async security(discordId:string){
    const {actor,verifiedAt,user}=await this.actor(discordId);
    return {data:{twoFactorEnabled:Boolean(user.discordMfaId),discordAccountLinked:true,linkVerifiedAt:verifiedAt.toISOString(),recentlyVerified:Date.now()-verifiedAt.getTime()<=RECENT}};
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
  @Get("account") async account(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string){return this.bridge.account(await this.id(a,d));}
  @Get("profile") async profile(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string){return this.bridge.profile(await this.id(a,d));}
  @Get(["security","security/2fa"]) async security(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string){return this.bridge.security(await this.id(a,d));}
  @Delete("account/link") async unlink(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string){return this.bridge.unlink(await this.id(a,d));}
  @Get("servers") async list(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string){return this.bridge.list(await this.id(a,d));}
  @Get("servers/:id/controlpanel") async control(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.control(await this.id(a,d),id);}
  @Get("servers/:id/resources") async resources(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.telemetry(await this.id(a,d),id,"resources");}
  @Get(["servers/:id/connect","servers/:id/allocations"]) async addresses(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.telemetry(await this.id(a,d),id,"addresses");}
  @Get("servers/:id/activity") async activity(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.activity(await this.id(a,d),id);}
  @Get("activity") async accountActivity(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string){return this.bridge.accountActivity(await this.id(a,d));}
  @Get("usage") async usage(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string){return this.bridge.usage(await this.id(a,d));}
  @Post("servers/:id/power") @Throttle({default:{ttl:60000,limit:10}}) async power(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string,@Body() b:{action?:unknown;confirm?:unknown}){return this.bridge.power(await this.id(a,d),id,b);}
  @Post("servers/:id/command") async command(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string,@Body() b:{command?:unknown}){return this.bridge.command(await this.id(a,d),id,b);}
  @Get("servers/:id/console") async console(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string,@Query("tail") tail?:string){return this.bridge.console(await this.id(a,d),id,Number(tail??200));}
  @Get("servers/:id/files/list") async listFiles(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string,@Query("path") path?:string){return this.bridge.files(await this.id(a,d),id,{action:"list",path});}
  @Get("servers/:id/files/read") async readFile(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string,@Query("path") path?:string){return this.bridge.files(await this.id(a,d),id,{action:"read",path});}
  @Post("servers/:id/files/delete") async deleteFile(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string,@Body() b:{path?:unknown;confirm?:unknown}){return this.bridge.files(await this.id(a,d),id,{...b,action:"delete"});}
  @Post("servers/:id/files/upload") async upload(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string,@Headers("x-upload-filename") filename:string,@Headers("x-upload-destination") destination:string,@Req() req:Request){return this.bridge.uploadStream(await this.id(a,d),id,filename,destination,req);}
  @Get("servers/:id/backups/list") async listBackups(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.backupsAction(await this.id(a,d),id,{action:"list"});}
  @Post("servers/:id/backups/create") async createBackup(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.backupsAction(await this.id(a,d),id,{action:"create"});}
  @Post("servers/:id/backups/restore") async restoreBackup(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string,@Body() b:{backupId?:unknown;confirm?:unknown}){return this.bridge.backupsAction(await this.id(a,d),id,{...b,action:"restore"});}
  @Get("servers/:id/subdomains/list") async listSubdomains(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.subdomains(await this.id(a,d),id,{action:"list"});}
  @Post("servers/:id/subdomains/create") async createSubdomain(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.subdomains(await this.id(a,d),id,{action:"create"});}
  @Post("servers/:id/subdomains/delete") async deleteSubdomain(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string,@Body() b:{hostname?:unknown;confirm?:unknown}){return this.bridge.subdomains(await this.id(a,d),id,{...b,action:"delete"});}
  @Get("servers/:id/startup") async startup(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.startup(await this.id(a,d),id);}
  @Get("servers/:id/players") async players(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.players(await this.id(a,d),id);}
  @Get("servers/:id/plugins/list") async listPlugins(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.plugins(await this.id(a,d),id,{action:"list"});}
  @Get("servers/:id/plugins/search") async searchPlugins(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string,@Query("q") q?:string){return this.bridge.plugins(await this.id(a,d),id,{action:"search",query:q});}
  @Post("servers/:id/plugins/install") async installPlugin(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string,@Body() b:{plugin?:unknown;versionId?:unknown}){return this.bridge.plugins(await this.id(a,d),id,{...b,action:"install"});}
  @Post("servers/:id/plugins/remove") async removePlugin(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string,@Body() b:{plugin?:unknown;confirm?:unknown}){return this.bridge.plugins(await this.id(a,d),id,{...b,action:"remove"});}
  @Get("servers/:id/versions/list") async listVersions(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string){return this.bridge.versions(await this.id(a,d),id,{action:"list"});}
  @Post("servers/:id/versions/set") async setVersion(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Param("id") id:string,@Body() b:{version?:unknown;confirm?:unknown}){return this.bridge.versions(await this.id(a,d),id,{...b,action:"set"});}
  @Post("support/tickets") @Throttle({default:{ttl:60000,limit:5}}) async support(@Headers("authorization") a:string,@Headers("x-discord-user-id") d:string,@Body() b:{subject?:unknown;body?:unknown;message?:unknown;priority?:unknown}){return this.bridge.support(await this.id(a,d),b);}
}
@Module({imports:[MongooseModule.forFeature([{name:DiscordPanelLink.name,schema:LinkSchema},{name:User.name,schema:UserSchema}]),ServicesModule,AuditModule,TicketsModule,IntegrationsModule,NodesModule,BackupsModule,DomainsModule,SoftwareModule],controllers:[LinkController,BridgeController],providers:[DiscordBridge]})
export class DiscordBridgeModule{}
