import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
require("reflect-metadata");
const { ServicesService } = require("../apps/api/dist/modules/services/services.service.js");
const { Types } = require("mongoose");

const id = "6b0c49ae24be410ea0b0cca2";
const actor = {id:"owner",role:"owner"};
function fixture(agentCall, extra = {}) {
  const row = {_id:new Types.ObjectId(id),nodeId:new Types.ObjectId(),status:"offline",deletionPending:true,deletionAttempts:1,...extra};
  const writes=[], calls=[];
  let removed=false;
  const model = {
    findById:async()=>removed?null:row,
    findOneAndUpdate:async(filter,update)=>{writes.push({filter,update});return removed?null:row;},
    updateOne:async(filter,update)=>{writes.push({filter,update});return {matchedCount:1};},
    exists:async()=>!removed,
    deleteOne:async()=>{calls.push("record");removed=true;return {deletedCount:1};},
    db:{collection:()=>({updateMany:async()=>{calls.push("allocations");}})}
  };
  const nodes={get:async()=>({status:"active"}),agentCall:async(...args)=>{calls.push(args[1]);return agentCall(...args);}};
  const service = new ServicesService(model,{},nodes,{log:async()=>{}});
  return {service,writes,calls,row};
}

test("verified agent reply releases allocations before removing service record",async()=>{
  const f=fixture(async()=>({status:"deleted",dataRetained:true,absenceVerified:true}));
  await f.service.runDeletionQueue();
  assert.deepEqual(f.calls,["/services/"+id+"/delete","allocations","record"]);
  assert.ok(f.writes.some(w=>w.update.$set?.deletionVerifiedAt instanceof Date));
});

test("lost response is reconciled only by authenticated positive absence check", async()=>{
  const f=fixture(async(_node,path)=>{if(path.endsWith("/delete"))throw Error("connection reset");return {absent:true};});
  await f.service.runDeletionQueue();
  assert.deepEqual(f.calls,["/services/"+id+"/delete","/services/"+id+"/presence","allocations","record"]);
});

test("unverified cleanup retains service and allocations and schedules retry",async()=>{
  const f=fixture(async(_node,path)=>path.endsWith("/delete")?{status:"deleted",dataRetained:true}:{absent:false});
  await f.service.runDeletionQueue();
  assert.equal(f.calls.includes("allocations"),false);
  assert.equal(f.calls.includes("record"),false);
  assert.ok(f.writes.some(w=>w.update.$set?.deletionError&&w.update.$set?.deletionNextAttemptAt instanceof Date));
});

test("final attempt records failure without automatically scheduling more deletions",async()=>{
  const f=fixture(async()=>{throw Error("offline");},{deletionAttempts:3});
  await f.service.runDeletionQueue();
  assert.equal(f.calls.includes("record"),false);
  assert.ok(f.writes.some(w=>w.update.$unset?.deletionNextAttemptAt===""));
});

test("persisted remote cleanup resumes database finalization after restart",async()=>{
  const f=fixture(async()=>{throw Error("must not contact node");},{deletionVerifiedAt:new Date()});
  await f.service.runDeletionQueue();
  assert.deepEqual(f.calls,["allocations","record"]);
});

test("deletion queues immediately and rejects customers",async()=>{
  const f=fixture(async()=>new Promise(()=>{}));
  await assert.rejects(f.service.remove(id,{id:"customer",role:"customer"}),/Only administrators/);
  // Disable worker for this test; its independent behavior is covered above.
  f.service.runDeletionQueue=async()=>{};
  assert.deepEqual(await f.service.remove(id,actor),{deleted:false,queued:true,status:"queued"});
  assert.equal(f.calls.length,0);
  assert.ok(f.writes.some(w=>w.update.$set?.deletionPending===true));
});
