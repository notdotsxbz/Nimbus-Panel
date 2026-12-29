import { httpMetricSnapshot } from "../../common/http-metrics";
import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Injectable, Module, OnModuleInit, OnModuleDestroy, Param, Patch, Post, Query } from "@nestjs/common";
import { InjectConnection } from "@nestjs/mongoose";
import { Connection, Types } from "mongoose";
import { randomUUID, createHash } from "node:crypto";
import { CurrentUser, Roles, type AuthUser } from "../../common/auth.decorators";
import { Public } from "../../common/public.decorator";
import { ServicesModule } from "../services/services.module";
import { ServicesService, serviceRuntimeStatus } from "../services/services.service";
import { planExpired } from "../services/plan-clock";
import { NodesModule } from "../nodes/nodes.module";
import { NodesService } from "../nodes/nodes.service";
import { BackupsModule } from "../backups/backups.module";
import { BackupsService } from "../backups/backups.service";
import { AppearanceModule } from "../appearance/appearance.module";
import { AppearanceService } from "../appearance/appearance.service";
import { AuditModule } from "../audit/audit.module";
import { AuditService } from "../audit/audit.service";
import { diagnoseLogs, isScheduleAction, scheduleInterval, validConsoleCommand, publicAgentUptime, type Finding } from "./operations-rules";

type Schedule={_id:string;serviceId:string;creatorId:string;action:"restart"|"backup"|"console";command?:string;intervalMinutes:number;enabled:boolean;nextRunAt:Date;leaseUntil?:Date|null;leaseId?:string;lastRunAt?:Date;lastResult?:string;createdAt:Date};
type PublicNode={key:string;state:"online"|"offline"|"maintenance"};
type StatusSample={_id:string;at:Date;nodes:PublicNode[];maintenance:boolean;state:string};
type Template={_id:string;name:string;type:string;softwareId:string;versionId:string;ramMb:number;diskGb:number;cpuPercent:number;durationDays?:number;createdAt:Date};
const validId=(id:unknown):id is string=>typeof id==="string"&&/^[a-f0-9]{24}$/i.test(id);
const admin=(actor:AuthUser)=>["owner","admin"].includes(actor.role);
const fresh=(node:{online?:boolean;lastHeartbeatAt?:Date;status?:string;maintenanceMode?:boolean})=>node.online===true&&!!node.lastHeartbeatAt&&Date.now()-new Date(node.lastHeartbeatAt).getTime()<60000&&node.status==="active"&&!node.maintenanceMode;
const statusKey=(id:unknown)=>createHash("sha256").update("nimbus-public-node:"+String(id)).digest("hex").slice(0,10);
@Injectable()
class Operations implements OnModuleInit,OnModuleDestroy {
 private timer?:ReturnType<typeof setInterval>;
 private working=false;
 private statusWorking=false;
 private lastSample=0;
 private statusCache?:{until:number;value:Promise<unknown>};
 constructor(@InjectConnection() private readonly db:Connection,private readonly services:ServicesService,private readonly nodes:NodesService,private readonly backups:BackupsService,private readonly audit:AuditService){}
 private get schedules(){return this.db.collection<Schedule>("service_schedules");}
 private get samples(){return this.db.collection<StatusSample>("public_status_samples");}
 private get templates(){return this.db.collection<Template>("service_templates");}
 async onModuleInit(){
  await Promise.all([this.schedules.createIndex({enabled:1,nextRunAt:1,leaseUntil:1}),this.schedules.createIndex({serviceId:1}),this.samples.createIndex({at:1},{expireAfterSeconds:30*86400})]);
  this.timer=setInterval(()=>{void this.tick();void this.recordStatus();},30000);this.timer.unref?.();
  void this.recordStatus();
 }
 onModuleDestroy(){if(this.timer)clearInterval(this.timer);}
 private async owned(id:string,actor:AuthUser){
  if(!validId(id))throw new BadRequestException("Invalid service");
  const service=await this.services.get(id,actor);
  if(!admin(actor)&&String(service.ownerId)!==actor.id)throw new ForbiddenException();
  if(service.deletionPending)throw new BadRequestException("Service deletion pending");
  return service;
 }
 async diagnostics(id:string,actor:AuthUser){
  const service=await this.owned(id,actor);
  const node=await this.nodes.get(String(service.nodeId)).catch(()=>null);
  const findings:Finding[]=[];
  const runtime=serviceRuntimeStatus(service,node);
  if(!node||runtime==="node-offline"||!node.online||!node.lastHeartbeatAt||Date.now()-new Date(node.lastHeartbeatAt).getTime()>60000) findings.push({code:"node",severity:"error",title:"Compute node is offline or heartbeat is stale",solution:"Contact support; the plan clock pauses during detected node outages."});
  else if(!fresh(node))findings.push({code:"maintenance",severity:"warning",title:"Node is not available for new operations",solution:"Wait until node maintenance or enrollment finishes."});
  if(service.status==="error")findings.push({code:"installation",severity:"error",title:"Installation failed",solution:"Review installation activity. An administrator can retry a verified failed installation."});
  if(runtime==="unhealthy")findings.push({code:"unhealthy",severity:"warning",title:"Container health check failed",solution:"Review your startup configuration and logs."});
  if(service.subscriptionStatus!=="active"||planExpired(service))findings.push({code:"plan",severity:"warning",title:"Plan is inactive",solution:"Contact the administrator about your service plan."});
  let logsChecked=false;
  if(node&&fresh(node)){
   try{const logs=await this.nodes.agentCall(node,`/logs/${service._id}?tail=250`,undefined,"GET",8000);findings.push(...diagnoseLogs(logs?.lines??logs?.logs??logs));logsChecked=true;}catch{}
  }
  return {runtime,logsChecked,findings,checkedAt:new Date()};
 }
 async config(id:string,actor:AuthUser){
  const s=await this.owned(id,actor);
  return {crashProtectionEnabled:s.crashProtectionEnabled===true,resourceAlertsEnabled:s.resourceAlertsEnabled===true,crashRecoveryAttempts:s.crashRecoveryAttempts??0};
 }
 async configure(id:string,actor:AuthUser,body:{crashProtectionEnabled?:unknown;resourceAlertsEnabled?:unknown}){
  const s=await this.owned(id,actor);const update:Record<string,unknown>={};
  for(const key of ["crashProtectionEnabled","resourceAlertsEnabled"] as const)if(body?.[key]!==undefined){if(typeof body[key]!=="boolean")throw new BadRequestException("Expected boolean");update[key]=body[key];}
  if(!Object.keys(update).length)throw new BadRequestException("No settings provided");
  if(body.crashProtectionEnabled===true&&!s.crashProtectionEnabled)update.crashRecoveryAttempts=0;
  await this.db.collection("services").updateOne({_id:s._id,ownerId:s.ownerId,deletionPending:{$ne:true}},{$set:update});
  await this.audit.log({actorId:actor.id,action:"services.automation.settings",targetId:id,sensitive:true});
  return this.config(id,actor);
 }
 async list(id:string,actor:AuthUser){await this.owned(id,actor);return this.schedules.find({serviceId:id}).sort({createdAt:-1}).limit(25).toArray();}
 async create(id:string,actor:AuthUser,body:{action?:unknown;intervalMinutes?:unknown;command?:unknown}){
  const service=await this.owned(id,actor);if(!isScheduleAction(body?.action))throw new BadRequestException("Unknown action");
  const interval=scheduleInterval(body.action,body.intervalMinutes);if(interval===null)throw new BadRequestException("Interval must be 5–10080 minutes (backups at least 60 minutes)");
  if(body.action==="console"&&(service.type!=="minecraft"||!validConsoleCommand(body.command)))throw new BadRequestException("Scheduled console commands require a Minecraft server and a valid command");
  if(await this.schedules.countDocuments({serviceId:id})>=10)throw new BadRequestException("Maximum 10 schedules per service");
  const row:Schedule={_id:randomUUID(),serviceId:id,creatorId:actor.id,action:body.action,intervalMinutes:interval,enabled:true,nextRunAt:new Date(Date.now()+interval*60000),createdAt:new Date(),...(body.action==="console"?{command:(body.command as string).trim()}:{})};
  await this.schedules.insertOne(row);await this.audit.log({actorId:actor.id,action:"schedule.create",targetId:id,sensitive:true});return row;
 }
 async toggle(id:string,task:string,actor:AuthUser,enabled:unknown){
  await this.owned(id,actor);if(typeof enabled!=="boolean")throw new BadRequestException("Expected enabled boolean");
  const row=await this.schedules.findOne({_id:task,serviceId:id});if(!row)throw new BadRequestException("Schedule not found");
  const result=await this.schedules.updateOne({_id:task,serviceId:id},{$set:{enabled,nextRunAt:new Date(Date.now()+row.intervalMinutes*60000)}});
  return {ok:result.matchedCount===1};
 }
 async remove(id:string,task:string,actor:AuthUser){await this.owned(id,actor);await this.schedules.deleteOne({_id:task,serviceId:id});return {ok:true};}
 private async tick(){
  if(this.working)return;this.working=true;
  try{
   const now=new Date();const due=await this.schedules.find({enabled:true,nextRunAt:{$lte:now},$or:[{leaseUntil:null},{leaseUntil:{$lte:now}}]}).sort({nextRunAt:1}).limit(10).toArray();
   for(const row of due){
    const leaseId=randomUUID(), at=new Date();
    const claim=await this.schedules.updateOne({_id:row._id,enabled:true,nextRunAt:row.nextRunAt,$or:[{leaseUntil:null},{leaseUntil:{$lte:at}}]},{$set:{leaseId,leaseUntil:new Date(at.getTime()+15*60000),lastRunAt:at,lastResult:"Running",nextRunAt:new Date(at.getTime()+row.intervalMinutes*60000)}});
    if(!claim.modifiedCount)continue;
    let lastResult="Completed";
    try{
     const user=validId(row.creatorId)?await this.db.collection("users").findOne({_id:new Types.ObjectId(row.creatorId),deletedAt:null,suspended:{$ne:true}},{projection:{role:1,email:1,username:1}}):null;
     if(!user)throw new Error("Schedule owner unavailable");
     const actor={id:row.creatorId,role:user.role,email:user.email,username:user.username} as AuthUser;
     const service=await this.owned(row.serviceId,actor);
     if(service.subscriptionStatus!=="active"||planExpired(service)||service.installationQueuedAt||service.replacementAllocationId||!["online","offline"].includes(service.status))throw Error("Service not ready");
     const node=await this.nodes.get(String(service.nodeId));if(!fresh(node))throw Error("Node unavailable");
     if(row.action==="restart")await this.services.power(row.serviceId,"restart",actor);
     else if(row.action==="backup"){
      if(await this.db.collection("backups").countDocuments({serviceId:service._id,trigger:"scheduled",status:{$in:["running","completed"]}})>=10)throw Error("Scheduled backup limit reached (10)");
      const backup=await this.backups.create(row.serviceId,actor,"scheduled","local");if(backup.status!=="completed")throw Error("Backup failed");
     }else if(row.action==="console"&&service.type==="minecraft"&&validConsoleCommand(row.command)){
      const result=await this.nodes.agentCall(node,`/exec/${service._id}`,{command:row.command,minecraft:true},"POST",15000);if(result?.error)throw Error("Console command failed");
      await this.audit.log({actorId:actor.id,action:"schedule.console",targetId:row.serviceId,sensitive:true});
     }else throw Error("Invalid schedule");
    }catch{lastResult="Failed or skipped — verify service, owner and node readiness; scheduled backups are limited to 10.";}
    await this.schedules.updateOne({_id:row._id,leaseId},{$set:{lastResult},$unset:{leaseId:"",leaseUntil:""}});
   }
  }catch{console.error("Nimbus schedule worker unavailable");}finally{this.working=false;}
 }
 private async snapshot(){
  const rows=await this.db.collection("nodes").find({status:{$in:["active","maintenance"]}},{projection:{_id:1,name:1,status:1,online:1,lastHeartbeatAt:1,maintenanceMode:1,"lastHeartbeat.uptimeSeconds":1}}).sort({_id:1}).limit(200).toArray();
  const settings=await this.db.collection<{_id:string;enabled:boolean}>("platform_settings").findOne({_id:"maintenance"});
  const nodes=rows.map(node=>{
   const key=statusKey(node._id);
   const state:PublicNode["state"]=node.maintenanceMode||node.status==="maintenance"?"maintenance":fresh(node as never)?"online":"offline";
   return {key,name:typeof node.name==="string"&&node.name.trim()?node.name.slice(0,128):"Compute "+key.toUpperCase(),state,...publicAgentUptime(state,node.lastHeartbeatAt,node.lastHeartbeat?.uptimeSeconds,Date.now())};
  });
  const maintenance=settings?.enabled===true;
  const state=maintenance?"maintenance":!nodes.length?"unknown":nodes.every(n=>n.state==="online")?"operational":nodes.every(n=>n.state==="offline")?"outage":"degraded";
  return {nodes,maintenance,state};
 }
 private async recordStatus(){
  if(this.statusWorking||Date.now()-this.lastSample<300000)return;
  this.statusWorking=true;try{const at=new Date(Math.floor(Date.now()/300000)*300000);const sample=await this.snapshot();await this.samples.updateOne({_id:at.toISOString()},{$setOnInsert:{at,...sample,nodes:sample.nodes.map(({key,state})=>({key,state}))}},{upsert:true});this.lastSample=Date.now();}catch{console.error("Nimbus status sample unavailable");}finally{this.statusWorking=false;}
 }
 async publicStatus(){
  if(this.statusCache&&this.statusCache.until>Date.now())return this.statusCache.value;
  const value=this.computePublicStatus().catch(error=>{this.statusCache=undefined;throw error;});this.statusCache={until:Date.now()+30000,value};return value;
 }
 private async computePublicStatus(){
  const [current,uptime,incidents]=await Promise.all([this.snapshot(),this.samples.aggregate([{$unwind:"$nodes"},{$group:{_id:"$nodes.key",observations:{$sum:1},online:{$sum:{$cond:[{$eq:["$nodes.state","online"]},1,0]}}}}]).toArray(),this.samples.find({state:{$in:["outage","degraded","maintenance"]}},{projection:{_id:0,at:1,state:1}}).sort({at:-1}).limit(30).toArray()]);
  return {...current,checkedAt:new Date(),nodes:current.nodes.map(n=>{const row=uptime.find(r=>r._id===n.key);return {...n,observations:row?.observations??0,uptime:row?.observations?Math.round(row.online/row.observations*10000)/100:null};}),incidents};
 }
 async apiHealth(){
  return {checkedAt:new Date(),database:this.db.readyState===1?"connected":"disconnected",uptimeSeconds:Math.floor(process.uptime()),...httpMetricSnapshot()};
 }
 async listTemplates(){return this.templates.find({}).sort({name:1}).limit(100).toArray();}
 async createTemplate(body:Record<string,unknown>,actor:AuthUser){
  const name=typeof body?.name==="string"?body.name.trim():"",type=body?.type;
  if(!name||name.length>80||typeof type!=="string"||!["minecraft","discord","website","backend","database","mongodb","nodejs","python","lavalink","custom","docker"].includes(type)||!validId(body.softwareId)||!validId(body.versionId))throw new BadRequestException("Enter a template name and approved software/version");
  const number=(key:string,min:number,max:number)=>{const value=body[key];if(typeof value!=="number"||!Number.isInteger(value)||value<min||value>max)throw new BadRequestException("Invalid "+key);return value;};
  const row:Template={_id:randomUUID(),name,type,softwareId:body.softwareId,versionId:body.versionId,ramMb:number("ramMb",256,1048576),diskGb:number("diskGb",1,100000),cpuPercent:number("cpuPercent",10,400),...(body.durationDays!==undefined?{durationDays:number("durationDays",1,3650)}:{}),createdAt:new Date()};
  if(await this.templates.countDocuments()>=100)throw new BadRequestException("Template limit reached");
  await this.templates.insertOne(row);await this.audit.log({actorId:actor.id,action:"template.create",sensitive:true});return row;
 }
 async deleteTemplate(id:string,actor:AuthUser){await this.templates.deleteOne({_id:id});await this.audit.log({actorId:actor.id,action:"template.delete",sensitive:true});return {ok:true};}
}
@Controller("operations")
class OperationsController{
 constructor(private readonly ops:Operations,private readonly appearance:AppearanceService){}
 @Public() @Get("status") status(@Query("view") view?:string){return view==="appearance"?this.appearance.getPublicStatusAppearance():this.ops.publicStatus();}
 @Get("api-health") @Roles("owner","admin","staff") apiHealth(){return this.ops.apiHealth();}
 @Get("templates") @Roles("owner","admin") templates(){return this.ops.listTemplates();}
 @Post("templates") @Roles("owner","admin") saveTemplate(@Body() body:Record<string,unknown>,@CurrentUser() actor:AuthUser){return this.ops.createTemplate(body,actor);}
 @Delete("templates/:template") @Roles("owner","admin") removeTemplate(@Param("template") id:string,@CurrentUser() actor:AuthUser){return this.ops.deleteTemplate(id,actor);}
 @Get(":id/diagnostics") diagnostics(@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.ops.diagnostics(id,actor);}
 @Get(":id/settings") settings(@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.ops.config(id,actor);}
 @Patch(":id/settings") configure(@Param("id") id:string,@Body() body:{crashProtectionEnabled?:unknown;resourceAlertsEnabled?:unknown},@CurrentUser() actor:AuthUser){return this.ops.configure(id,actor,body);}
 @Get(":id/schedules") list(@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.ops.list(id,actor);}
 @Post(":id/schedules") create(@Param("id") id:string,@Body() body:{action?:unknown;intervalMinutes?:unknown;command?:unknown},@CurrentUser() actor:AuthUser){return this.ops.create(id,actor,body);}
 @Patch(":id/schedules/:task") toggle(@Param("id") id:string,@Param("task") task:string,@Body() body:{enabled?:unknown},@CurrentUser() actor:AuthUser){return this.ops.toggle(id,task,actor,body?.enabled);}
 @Delete(":id/schedules/:task") remove(@Param("id") id:string,@Param("task") task:string,@CurrentUser() actor:AuthUser){return this.ops.remove(id,task,actor);}
}
@Module({imports:[ServicesModule,NodesModule,BackupsModule,AuditModule,AppearanceModule],controllers:[OperationsController],providers:[Operations]})
export class OperationsModule{}
