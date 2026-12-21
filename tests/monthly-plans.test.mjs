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
 const row={_id:new Types.ObjectId(),expiresAt:expiry,subscriptionStatus:"active"};
 const model={findOneAndUpdate:async(filter,update)=>{
   assert.deepEqual(filter.deletionPending,{$ne:true});
   assert.equal(filter.expiresAt,expiry);
   assert.equal(update.$set.expiresAt.getTime(),expiry.getTime()+31*day);
   return {...row,...update.$set};
 }};
 const service=new ServicesService(model,{},{},{log:async()=>{}});
 service.get=async()=>row;
 assert.equal((await service.extendPlan("id",actor)).expiresAt.getTime(),expiry.getTime()+31*day);
 await assert.rejects(service.extendPlan("id",{role:"customer"}),/Only administrators/);
 row.deletionPending=true;
 await assert.rejects(service.extendPlan("id",actor),/Deletion has begun/);
 row.deletionPending=false;row.expiresAt=undefined;
 await assert.rejects(service.extendPlan("id",actor),/Unlimited/);
});
test("expiry claims only overdue, non-busy finite plans and honors concurrent renewals",async()=>{
 const rows=[{_id:new Types.ObjectId()},{_id:new Types.ObjectId()}];
 const audit=[];
 let n=0,queue=0;
 const model={find:filter=>{assert.ok(filter.expiresAt.$lte instanceof Date);assert.deepEqual(filter.subscriptionStatus.$in,["active","suspended"]);assert.equal(filter.installationQueuedAt,null);return{limit:async()=>rows};},
 findOneAndUpdate:async(filter,update)=>{
  assert.ok(filter.expiresAt.$lte instanceof Date);
  assert.equal(filter.deletionPending.$ne,true);
  assert.equal(update.$set.deletionReason,"expiry");
  assert.equal(update.$set.subscriptionStatus,"expired");
  assert.equal(update.$set.deletionPending,true);
  return ++n===1?rows[0]:null; // renewed between read and claim
 }};
 const service=new ServicesService(model,{}, {},{log:async item=>audit.push(item)});
 service.runDeletionQueue=async()=>{queue++;};
 assert.equal(await service.expireSweep(),1);
 assert.equal(queue,1);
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
