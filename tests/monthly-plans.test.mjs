import {test} from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
require("reflect-metadata");
const { ServicesService, monthlyExpiry, PLAN_MONTH_MS }=require("../apps/api/dist/modules/services/services.service.js");
const { Types }=require("mongoose");
const actor={id:"admin",role:"admin"};
const day=86400000;
test("31-day plan months are calculated on the server and validated",()=>{
 assert.equal(PLAN_MONTH_MS,31*day);
 assert.equal(monthlyExpiry(2,100).getTime(),100+62*day);
 for(const bad of [0,-1,1.5,121,"1",null,NaN])assert.throws(()=>monthlyExpiry(bad),/1–120 months/);
});
test("one month extension preserves remaining time and uses an atomic deletion guard",async()=>{
 const expiry=new Date(Date.now()+5*day);
 const row={_id:new Types.ObjectId(),nodeId:new Types.ObjectId(),expiresAt:expiry,subscriptionStatus:"active"};
 const model={findOneAndUpdate:async(filter,update)=>{
   assert.deepEqual(filter.deletionPending,{$ne:true});
   assert.equal(filter.expiresAt,expiry);
   assert.equal(update.$set.expiresAt.getTime(),expiry.getTime()+31*day);
   return {...row,...update.$set};
 }};
 const service=new ServicesService(model,{}, {withPlanClock:async(id,fn)=>fn({_id:id,online:true,lastHeartbeatAt:new Date()}),pauseNodePlans:async()=>null},{log:async()=>{}});
 service.get=async()=>row;
 assert.equal((await service.extendPlan("id",actor)).expiresAt.getTime(),expiry.getTime()+31*day);
 await assert.rejects(service.extendPlan("id",{role:"customer"}),/Only administrators/);
 row.deletionPending=true;
 await assert.rejects(service.extendPlan("id",actor),/Deletion has begun/);
 row.deletionPending=false;row.expiresAt=undefined;
 await assert.rejects(service.extendPlan("id",actor),/Unlimited/);
});
test("expiry claims only overdue, non-busy finite plans and honors concurrent renewals",async()=>{
 const rows=[{_id:new Types.ObjectId(),nodeId:new Types.ObjectId()},{_id:new Types.ObjectId(),nodeId:new Types.ObjectId()}];
 const audit=[];
 let n=0,queue=0;
 const model={find:filter=>{assert.ok(filter.expiresAt.$lte instanceof Date);assert.deepEqual(filter.subscriptionStatus.$in,["active","suspended"]);assert.equal(filter.installationQueuedAt,null);return{limit:async()=>rows};},
 findOneAndUpdate:async(filter,update)=>{
  assert.ok(filter.expiresAt.$lte instanceof Date);
  assert.equal(filter.deletionPending.$ne,true);
  assert.ok(update.$set.expiryGraceUntil.getTime()>=Date.now()+7*day-1000);
  assert.equal(update.$set.subscriptionStatus,"expired");
  assert.equal(update.$set.deletionPending,undefined);
  return ++n===1?rows[0]:null; // renewed between read and claim
 }};
 const service=new ServicesService(model,{}, {withPlanClock:async(id,fn)=>fn({_id:id,online:true,lastHeartbeatAt:new Date()}),pauseNodePlans:async()=>null},{log:async item=>audit.push(item)});
 service.runDeletionQueue=async()=>{queue++;};
 assert.equal(await service.expireSweep(),1);
 assert.equal(queue,0);
 assert.equal(audit.length,1);
});
test("expiry deletion continues retrying after three failures without releasing allocation",async()=>{
 const row={_id:new Types.ObjectId(),nodeId:new Types.ObjectId(),deletionPending:true,deletionReason:"expiry",deletionAttempts:12};
 let retry;
 const model={findOneAndUpdate:async()=>row,updateOne:async(_f,u)=>{retry=u;return {matchedCount:1};},deleteOne:async()=>assert.fail("unverified deletion"),db:{collection:()=>assert.fail("unverified allocation release")}};
 const svc=new ServicesService(model,{}, {get:async()=>({status:"active"}),checkAgent:async()=>({reachable:false,note:"offline"})},{log:async()=>{}});
 await svc.runDeletionQueue();
 assert.ok(retry.$set.deletionNextAttemptAt instanceof Date);
 assert.ok(retry.$set.deletionNextAttemptAt.getTime()>Date.now());
 assert.equal(retry.$set.deletionError,"offline");
});
test("confirmed expiry deletion releases allocation and removes record",async()=>{
 const row={_id:new Types.ObjectId(),nodeId:new Types.ObjectId(),deletionPending:true,deletionReason:"expiry",deletionAttempts:1};
 const calls=[];
 const model={findOneAndUpdate:async()=>row,updateOne:async()=>({matchedCount:1}),exists:async()=>true,deleteOne:async()=>{calls.push("record");return {deletedCount:1};},db:{collection:()=>({updateMany:async()=>calls.push("allocations")})}};
 const svc=new ServicesService(model,{}, {get:async()=>({status:"active"}),checkAgent:async()=>({reachable:true}),agentCall:async()=>{calls.push("verified");return {status:"deleted",absenceVerified:true,dataRetained:true};}},{log:async()=>{}});
 await svc.runDeletionQueue();
 assert.deepEqual(calls,["verified","allocations","record"]);
});

test("sidebar marks only the most specific matching navigation destination",()=>{
 const fs=require("node:fs"),ts=require("typescript");
 const source=fs.readFileSync(new URL("../apps/web/src/components/shell.tsx",import.meta.url),"utf8");
 const {outputText}=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,esModuleInterop:true}});
 const mod={exports:{}};
 new Function("require","module","exports",outputText)(name=>name.startsWith("@/")||name.startsWith("next/")||name.startsWith("react")?{}:require(name),mod,mod.exports);
 const sections=[{items:[{href:"/admin"},{href:"/admin/network"},{href:"/dashboard"},{href:"/dashboard/services"}]}];
 assert.equal(mod.exports.activeNavHref("/admin/network",sections),"/admin/network");
 assert.equal(mod.exports.activeNavHref("/admin",sections),"/admin");
 assert.equal(mod.exports.activeNavHref("/dashboard/services/id",sections),"/dashboard/services");
});

test("day durations are validated and calculated without changing legacy months", async()=>{
 const {dailyExpiry}=require("../apps/api/dist/modules/services/services.service.js");
 assert.equal(dailyExpiry(7,100).getTime(),100+7*day);
 for(const bad of [0,-1,1.5,3651,"1",null,NaN])assert.throws(()=>dailyExpiry(bad),/1–3650 days/);
 const node={_id:new Types.ObjectId(),online:true,lastHeartbeatAt:new Date(),ramTotalMb:8192,diskTotalGb:100};
 const model={create:async row=>({...row,_id:new Types.ObjectId()})};
 const svc=new ServicesService(model,{findById:async()=>({role:"customer"})},{get:async()=>node},{log:async()=>{}});
 svc.allocatedRam=async()=>0;svc.allocatedDisk=async()=>0;
 const dto={name:"daily",type:"docker",ownerId:new Types.ObjectId().toString(),nodeId:node._id.toString(),ramMb:1024,diskGb:10,cpuPercent:100,dockerImage:"nginx",durationDays:7};
 const before=Date.now();
 const row=await svc.create(dto,actor,{id:new Types.ObjectId()});
 assert.ok(row.expiresAt.getTime()>=before+7*day&&row.expiresAt.getTime()<=Date.now()+7*day);
 await assert.rejects(svc.create({...dto,durationMonths:1},actor),/Choose only one/);
});

test("node outage boundary freezes remaining time, including after the original deadline",()=>{
 const {nodeOutageAt,visiblePause,planExpired}=require("../apps/api/dist/modules/services/plan-clock.js");
 const last=new Date("2026-01-01T00:00:00Z"),start=new Date(last.getTime()+60000),now=start.getTime()+3*day;
 const node={online:true,lastHeartbeatAt:last,status:"active"};
 assert.equal(nodeOutageAt(node,last.getTime()+59999),null);
 assert.deepEqual(nodeOutageAt(node,now),start);
 const row={expiresAt:new Date(start.getTime()+2*day),createdAt:new Date(last.getTime()-day),subscriptionStatus:"active"};
 assert.deepEqual(visiblePause(row,node,now),start);
 assert.equal(planExpired({...row,expiryPausedAt:start},now),false);
 assert.equal(visiblePause({...row,expiresAt:start},node,now),null);
 assert.equal(visiblePause({...row,expiryResumedAt:new Date(now)},node,now),null);
});
test("renewing during an outage adds days to frozen time and unlimited clears the pause",()=>{
 const {planDeadline}=require("../apps/api/dist/modules/services/plan-clock.js");
 const pausedAt=new Date(1000000),expiry=new Date(pausedAt.getTime()+2*day),now=pausedAt.getTime()+5*day;
 const plan={expiresAt:expiry,expiryPausedAt:pausedAt};
 const added=planDeadline(plan,null,true,now,31*day,pausedAt);
 assert.equal(added.expiry.getTime(),pausedAt.getTime()+33*day);
 const reset=planDeadline(plan,new Date(now+7*day),false,now,31*day,pausedAt);
 assert.equal(reset.expiry.getTime(),pausedAt.getTime()+7*day);
 assert.deepEqual(planDeadline(plan,null,false,now,31*day,pausedAt),{expiry:null,pausedAt:null});
});
test("node clock writes pause and resume with atomic database guards and deadline shift",async()=>{
 const {NodesService}=require("../apps/api/dist/modules/nodes/nodes.service.js");
 const writes=[],model={collection:{updateMany:async(filter,pipeline)=>{writes.push({filter,pipeline});}}};
 const svc=new NodesService({},model,{}, {},{});
 const node={_id:new Types.ObjectId(),online:true,lastHeartbeatAt:new Date(1000)};
 const outage=await svc.pauseNodePlans(node,100000);
 assert.equal(outage.getTime(),61000);
 assert.equal(writes[0].filter.expiryPausedAt,null);
 assert.deepEqual(writes[0].filter.deletionPending,{$ne:true});
 assert.deepEqual(writes[0].filter.expiryResumedAt,{$not:{$gte:outage}});
 const recovery=new Date(200000);
 await svc.resumeNodePlans(node,recovery);
 assert.deepEqual(writes[1].pipeline,[{$set:{expiresAt:{$add:["$expiresAt",{$subtract:[recovery,"$expiryPausedAt"]}]},expiryResumedAt:recovery}},{$unset:"expiryPausedAt"}]);
});

test("heartbeat recovery pauses a missed outage before publishing fresh online status",async()=>{
 const {NodesService}=require("../apps/api/dist/modules/nodes/nodes.service.js");
 const calls=[],node={_id:new Types.ObjectId(),online:true,status:"active",lastHeartbeatAt:new Date(Date.now()-120000),save:async()=>{calls.push("heartbeat");}};
 const svc=new NodesService({findById:async()=>node},{},{},{},{});
 svc.pauseNodePlans=async()=>{calls.push("pause");};
 svc.resumeNodePlans=async()=>{calls.push("resume");};
 await svc.heartbeat(node,{});
 assert.deepEqual(calls,["pause","resume","heartbeat"]);
 await svc.heartbeat(node,{});
 assert.deepEqual(calls,["pause","resume","heartbeat","heartbeat"]);
});
test("expiry after outage start is never queued before recovery",async()=>{
 const now=Date.now(),lastHeartbeatAt=new Date(now-120000);
 const service={_id:new Types.ObjectId(),nodeId:new Types.ObjectId(),expiresAt:new Date(now-10000)};
 let attempts=0,paused=0;
 const model={find:()=>({limit:async()=>[service]}),findOneAndUpdate:async(filter)=>{
  attempts++;
  assert.equal(filter.expiryPausedAt,null);
  assert.ok(filter.expiresAt.$lte.getTime()<service.expiresAt.getTime());
  return null;
 }};
 const svc=new ServicesService(model,{}, {withPlanClock:async(_id,fn)=>fn({online:false,lastHeartbeatAt}),pauseNodePlans:async()=>{paused++;}},{log:async()=>assert.fail("must not queue deletion")});
 assert.equal(await svc.expireSweep(),0);
 assert.equal(paused,1);assert.equal(attempts,1);
});

test("retention claims no verified stop when the node is unreachable", async()=>{
 const row={_id:new Types.ObjectId(),nodeId:new Types.ObjectId(),containerId:"existing"};
 const writes=[];
 const svc=new ServicesService({findOneAndUpdate:async()=>row,updateOne:async(f,u)=>writes.push(u),updateMany:async(f,u)=>{assert.deepEqual(f.retentionStopVerifiedAt,{$type:"date"});assert.ok(u.$set.recycledAt);}}, {}, {get:async()=>({online:false,status:"active",lastHeartbeatAt:new Date(0)}),agentCall:async()=>assert.fail("offline node")},{log:async()=>{}});
 await svc.retentionSweep();
 assert.equal(writes.length,1);assert.equal(writes[0].$set.retentionStopVerifiedAt,undefined);assert.ok(writes[0].$set.retentionError);
});
test("retention marks suspension only after agent confirms offline",async()=>{
 const row={_id:new Types.ObjectId(),nodeId:new Types.ObjectId(),containerId:"existing"};
 let write;
 const svc=new ServicesService({findOneAndUpdate:async()=>row,updateOne:async(f,u)=>{write=u;},updateMany:async()=>{}}, {}, {get:async()=>({online:true,status:"active",lastHeartbeatAt:new Date()}),agentCall:async(_node,path)=>{assert.match(path,/\/stop$/);return {status:"offline"};}},{log:async()=>{}});
 await svc.retentionSweep();
 assert.equal(write.$set.status,"suspended");assert.ok(write.$set.retentionStopVerifiedAt instanceof Date);
});
