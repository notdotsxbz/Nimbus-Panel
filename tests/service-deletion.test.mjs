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
  const nodes={get:async()=>({status:"active"}),checkAgent:async()=>({reachable:true}),agentCall:async(...args)=>{calls.push(args[1]);return agentCall(...args);}};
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

test("unreachable agent retains records and reports the firewall error before deletion",async()=>{
  const f=fixture(async()=>{throw Error("must not call delete");});
  f.service.nodes.checkAgent=async()=>({reachable:false,note:"Panel cannot reach TCP 7443"});
  await f.service.runDeletionQueue();
  assert.deepEqual(f.calls,[]);
  assert.ok(f.writes.some(w=>w.update.$set?.deletionError?.includes("TCP 7443")));
});

const { NodesService, normalizePrivateAgentIp } = require("../apps/api/dist/modules/nodes/nodes.service.js");
test("private agent IP validates RFC1918 only and permits clearing",()=>{
  for(const ip of ["10.0.0.1","172.16.0.1","172.31.0.1","192.168.0.1"]) assert.equal(normalizePrivateAgentIp(ip),ip);
  for(const ip of ["172.32.0.1","169.254.169.254","127.0.0.1","8.8.8.8","10.0.0.256","https://10.0.0.1"]) assert.throws(()=>normalizePrivateAgentIp(ip),/RFC1918/);
  assert.equal(normalizePrivateAgentIp(""),undefined);
});
test("fresh heartbeat does not substitute for an authenticated agent connection",async()=>{
  const nodes = new NodesService({},{},{},{},{});
  nodes.get=async()=>({online:true,status:"active"});
  nodes.agentCall=async(_node,path,_body,method,timeout)=>{
    assert.equal(path,"/services/000000000000000000000000/capabilities");
    assert.equal(method,"GET");
    assert.equal(timeout,5000);
    return {minecraftPortPublishing:true};
  };
  assert.equal((await nodes.checkAgent(id)).reachable,true);
  nodes.agentCall=async()=>{throw Object.assign(new Error("timeout"),{isAxiosError:true,code:"ECONNABORTED"});};
  const result=await nodes.checkAgent(id);
  assert.equal(result.reachable,false);
  assert.match(result.note,/TCP 7443/);
});

test("node status requires fresh heartbeat AND authenticated current endpoint",async()=>{
  const nodes = new NodesService({},{},{},{},{});
  const node={online:true,status:"active",lastHeartbeatAt:new Date(),ip:"192.0.2.9",lastHeartbeat:{publicIpv4:"192.0.2.9",publicIpSource:"aws-imdsv2"},agentUrl:"https://192.0.2.9:7443"};
  let probes=0;
  nodes.agentCall=async(target)=>{
    probes++;
    if(target.agentUrl.includes("192.0.2.9"))throw Object.assign(new Error("timeout"),{isAxiosError:true,code:"ECONNABORTED"});
    return {minecraftPortPublishing:true};
  };
  let result=await nodes.connectionStatus(node);
  assert.equal(result.status,"degraded");
  assert.equal(result.heartbeatFresh,true);
  assert.equal(result.agentReachable,false);
  node.agentUrl="https://10.0.0.8:7443";
  result=await nodes.connectionStatus(node);
  assert.equal(result.status,"online");
  assert.equal(result.agentReachable,true);
  assert.ok(result.checkedAt);
  node.ip="192.0.2.99"; // wrong public IP, same healthy private agent
  result=await nodes.connectionStatus(node);
  assert.equal(result.status,"degraded");
  assert.equal(result.agentReachable,true);
  assert.equal(result.publicIpStatus,"mismatch");
  assert.equal(result.observedPublicIp,"192.0.2.9");
  node.ip="192.0.2.9";
  const previousHeartbeat=node.lastHeartbeat;
  node.lastHeartbeat={};
  result=await nodes.connectionStatus(node);
  assert.equal(result.status,"degraded");
  assert.equal(result.publicIpStatus,"unverified");
  node.lastHeartbeat=previousHeartbeat;
  node.maintenanceMode=true;
  assert.equal((await nodes.connectionStatus(node)).status,"maintenance");
  node.lastHeartbeatAt=new Date(Date.now()-61000);
  result=await nodes.connectionStatus(node);
  assert.equal(result.status,"offline");
  assert.equal(result.agentReachable,null);
  assert.equal(probes,5);
});

test("service capacity excludes heartbeat-only nodes",async()=>{
  const bad={_id:new Types.ObjectId(),name:"bad",online:true,status:"active",lastHeartbeatAt:new Date(),ip:"192.0.2.9",lastHeartbeat:{publicIpv4:"192.0.2.9",publicIpSource:"https-egress"},ramTotalMb:4096,diskTotalGb:20,agentUrl:"https://192.0.2.9:7443"};
  const good={...bad,_id:new Types.ObjectId(),name:"good",agentUrl:"https://10.0.0.8:7443"};
  const wrong={...good,_id:new Types.ObjectId(),name:"wrong",ip:"192.0.2.77"};
  const unverified={...good,_id:new Types.ObjectId(),name:"unverified",lastHeartbeat:{}};
  const nodes=new NodesService({find:async()=>[bad,good,wrong,unverified]},{find:async()=>[]},{},{},{});
  nodes.agentCall=async(target)=>target!==bad?{minecraftPortPublishing:true}:{};
  const capacity=await nodes.findCapacity(512,1);
  assert.deepEqual(capacity.map(n=>n.name),["good"]);
  assert.equal(capacity[0].healthy,true);
});

test("background catalog assignment persists a job without waiting for Docker", async()=>{
  let created;
  const model={create:async row=>{created={...row,_id:new Types.ObjectId(),activity:[]};return created;}};
  const node={_id:new Types.ObjectId(),online:true,status:"active",lastHeartbeatAt:new Date(),ramTotalMb:8192,diskTotalGb:100};
  const service=new ServicesService(model,{findById:async()=>({role:"customer"})},{get:async()=>node,agentCall:async()=>{throw Error("must not call agent before acknowledgement");}},{log:async()=>{}});
  service.allocatedRam=async()=>0;service.allocatedDisk=async()=>0;
  const job={id:new Types.ObjectId(),requestedBy:new Types.ObjectId(),softwareId:new Types.ObjectId(),versionId:new Types.ObjectId()};
  const result=await service.create({name:"queued",type:"docker",ownerId:new Types.ObjectId().toString(),nodeId:node._id.toString(),ramMb:1024,diskGb:10,cpuPercent:100,dockerImage:"nginx:alpine"},actor,job);
  assert.equal(result.status,"installing");
  assert.ok(created.installationQueuedAt instanceof Date);
  assert.deepEqual(created.installationOperation,job);
});

test("installation queue verifies agent result and persists history before clearing marker",async()=>{
  const job={id:new Types.ObjectId(),requestedBy:new Types.ObjectId(),softwareId:new Types.ObjectId(),versionId:new Types.ObjectId()};
  const row={_id:new Types.ObjectId(),nodeId:new Types.ObjectId(),status:"installing",subscriptionStatus:"active",type:"docker",dockerImage:"nginx:alpine",ramMb:1024,cpuPercent:100,diskGb:10,envVars:new Map(),activity:[],installationQueuedAt:new Date(),installationOperation:job,save:async()=>{}};
  const writes=[];
  const model={updateMany:async()=>{},findOne:async()=>null,findOneAndUpdate:async(_filter,update)=>{row.installationLeaseUntil=update.$set.installationLeaseUntil;return row;},updateOne:async(_guard,update)=>{writes.push(update);},db:{collection:()=>({updateOne:async(_guard,update)=>writes.push(update)})}};
  const nodes={get:async()=>({online:true,status:"active",lastHeartbeatAt:new Date()}),checkAgent:async()=>({reachable:true}),agentCall:async()=>({status:"online",running:true,installedImage:"nginx:alpine",containerId:"container"})};
  const service=new ServicesService(model,{},nodes,{log:async()=>{}});
  await service.runInstallationQueue();
  assert.equal(row.status,"online");
  assert.equal(row.containerId,"container");
  assert.equal(writes[0].$set.status,"completed");
  assert.equal(writes[1].$unset.installationQueuedAt,"");
});

test("installation queue does not falsely report online on unreachable agent",async()=>{
  const row={_id:new Types.ObjectId(),nodeId:new Types.ObjectId(),status:"installing",subscriptionStatus:"active",activity:[],installationQueuedAt:new Date(),save:async()=>{}};
  const model={updateMany:async()=>{},findOne:async()=>null,findOneAndUpdate:async()=>row,updateOne:async()=>{}};
  const nodes={get:async()=>({online:true,status:"active",lastHeartbeatAt:new Date()}),checkAgent:async()=>({reachable:false,note:"Agent is unreachable"}),agentCall:async()=>{throw Error("must not install");}};
  const service=new ServicesService(model,{},nodes,{log:async()=>{}});
  await service.runInstallationQueue();
  assert.equal(row.status,"error");
  assert.equal(row.activity.at(-1).detail,"Agent is unreachable");
});

test("Minecraft installation request budget covers slow startup without changing health requirements",()=>{
  const { installationRequestTimeout }=require("../apps/api/dist/modules/software/minecraft-runtime.js");
  assert.equal(installationRequestTimeout("itzg/minecraft-server:java8"),35*60_000);
  assert.equal(installationRequestTimeout("itzg/minecraft-server:java21","minecraft-log"),35*60_000);
  assert.equal(installationRequestTimeout("custom/server:latest","minecraft-log"),35*60_000);
  assert.equal(installationRequestTimeout("nginx:alpine"),15*60_000);
});


test("Minecraft telemetry never returns raw origin IP even without hostname",async()=>{
 const row={_id:new Types.ObjectId(id),nodeId:new Types.ObjectId(),type:"minecraft",containerId:"container",ownerId:new Types.ObjectId()};
 const records=[{hostname:"play.example.org",ip:"192.0.2.10",port:4001,protocol:"tcp"},{ip:"192.0.2.11",port:4002,protocol:"tcp"},{hostname:"192.0.2.12",ip:"192.0.2.12",port:4003,protocol:"tcp"}];
 const model={findById:async()=>row,db:{collection:()=>({find:filter=>{
  assert.deepEqual(filter,{serviceId:row._id,nodeId:row.nodeId});
  return {toArray:async()=>records};
 }})}};
 const service=new ServicesService(model,{},{
  get:async()=>({}),agentCall:async()=>({running:true,ports:[4001]})
 },{});
 const result=await service.telemetry(id,{id:row.ownerId.toString(),role:"customer"});
 assert.deepEqual(result.allocations,[
  {host:"play.example.org",port:4001,protocol:"tcp",published:true},
  {host:null,port:4002,protocol:"tcp",published:false},
  {host:null,port:4003,protocol:"tcp",published:false}
 ]);
 assert.doesNotMatch(JSON.stringify(result),/192\.0\.2\./);
});

test("Minecraft reinstall queues without calling the legacy destructive agent endpoint",async()=>{
 const row={_id:new Types.ObjectId(id),nodeId:new Types.ObjectId(),type:"minecraft",dockerImage:"itzg/minecraft-server:java21",status:"offline",subscriptionStatus:"active",containerId:"old",expiresAt:new Date(Date.now()+86400000)};
 const svc=new ServicesService({findOneAndUpdate:async(filter,update)=>{
  assert.equal(filter.status,"offline");assert.equal(filter.deletionPending.$ne,true);
  assert.equal(update.$set.reinstallationRequested,true);
  assert.ok(update.$set.installationQueuedAt instanceof Date);
  assert.equal(update.$set.expiresAt,undefined);
  return {...row,...update.$set};
 }},{},{get:async()=>({}),agentCall:async()=>assert.fail("no synchronous agent call")},{log:async()=>{}});
 svc.get=async()=>row;
 const result=await svc.power(id,"reinstall",actor);
 assert.equal(result.status,"installing");
 assert.equal(result.expiresAt,row.expiresAt);
 assert.equal(result.containerId,"old");
});

test("reinstall worker verifies data-preserving cleanup before installing and clears stale container ID",async()=>{
 const axios=require("axios");
 const old=axios.get;
 const version="1.21.4";
 axios.get=async url=>{
  if(url.includes("version_manifest_v2.json"))return {data:{versions:[{id:version,url:"https://piston-meta.mojang.com/test.json"}]}};
  if(url.includes("test.json"))return {data:{id:version,javaVersion:{majorVersion:21},downloads:{server:{url:"https://piston-data.mojang.com/server.jar"}}}};
  if(url.includes("images.json"))return {data:[{tag:"java21"}]};
  assert.fail("unexpected metadata URL "+url);
 };
 try{
  for(const confirmed of [true,false]){
   const row={_id:new Types.ObjectId(id),nodeId:new Types.ObjectId(),status:"installing",subscriptionStatus:"active",type:"minecraft",dockerImage:"itzg/minecraft-server:java21",softwareVersion:version,ramMb:2048,envVars:new Map([["TYPE","VANILLA"]]),activity:[],containerId:"old",reinstallationRequested:true,installationQueuedAt:new Date(),save:async()=>{}};
   const model={updateMany:async()=>{},findOne:async()=>null,findOneAndUpdate:async()=>row,updateOne:async()=>{}};
   const nodes={get:async()=>({online:true,status:"active",lastHeartbeatAt:new Date()}),checkAgent:async()=>({reachable:true}),agentCall:async(_node,path)=>{assert.match(path,/prepare-reinstall$/);return {absenceVerified:confirmed,dataRetained:true};}};
   const svc=new ServicesService(model,{},nodes,{log:async()=>{}});
   let installed=false;
   svc.installExisting=async r=>{installed=true;assert.equal(r.containerId,undefined);assert.equal(r.expectedVersion,version);r.status="online";};
   await svc.runInstallationQueue();
   assert.equal(installed,confirmed);
   assert.equal(row.status,confirmed?"online":"error");
  }
 }finally{axios.get=old;}
});


test("node list and health never expose heartbeat-only true as verified online",async()=>{
 const node={_id:new Types.ObjectId(),ip:"192.0.2.99",online:true,status:"active",lastHeartbeatAt:new Date(),lastHeartbeat:{publicIpv4:"192.0.2.10",publicIpSource:"aws-imdsv2"},toObject(){return {...this}}};
 const nodes=new NodesService({updateMany:async()=>{},find:()=>({sort:async()=>[node]})},{},{},{},{});
 nodes.get=async()=>node;
 nodes.agentCall=async()=>({minecraftPortPublishing:true});
 const [listed]=await nodes.list();
 assert.equal(listed.online,false);
 assert.equal(listed.connection.publicIpStatus,"mismatch");
 assert.equal(listed.connection.agentReachable,true);
 assert.equal((await nodes.refreshHealth(node._id.toString())).online,false);
 assert.equal(node.online,true,"management heartbeat must remain available");
});

test("Minecraft creation rejects mismatched public IP even with live private agent",async()=>{
 const node={_id:new Types.ObjectId(),online:true,status:"active",lastHeartbeatAt:new Date(),ramTotalMb:4096,diskTotalGb:20};
 const svc=new ServicesService({create:async()=>assert.fail("must not provision")},{findById:async()=>({role:"customer"})},{
  get:async()=>node,connectionStatus:async()=>({status:"degraded",agentReachable:true,publicIpStatus:"mismatch",addressNote:"Configured public IP differs"})
 },{});
 await assert.rejects(svc.create({name:"bad-address",type:"minecraft",ownerId:new Types.ObjectId().toString(),nodeId:node._id.toString(),ramMb:1024,diskGb:5,cpuPercent:100,dockerImage:"itzg/minecraft-server:java21"},{id:"admin",role:"admin"}),/Configured public IP differs/);
});

test("service runtime never trusts stored online state after node goes offline", async()=>{
 const {serviceRuntimeStatus}=await import("../apps/api/dist/modules/services/services.service.js");
 const id="6b28fee8670d33e45ff9aec4";
 const service={_id:id,type:"minecraft",status:"online"};
 const now=Date.now();
 const node={status:"active",online:true,lastHeartbeatAt:new Date(now),ip:"192.0.2.10",lastHeartbeat:{publicIpv4:"192.0.2.10",publicIpSource:"aws-imdsv2",serviceRuntimeComplete:true,serviceRuntime:{[id]:"healthy"}}};
 assert.equal(serviceRuntimeStatus(service,node,now),"healthy");
 assert.equal(serviceRuntimeStatus(service,{...node,online:false},now),"node-offline");
 assert.equal(serviceRuntimeStatus(service,node,now+60001),"node-offline");
 assert.equal(serviceRuntimeStatus(service,null,now),"node-offline");
 assert.equal(serviceRuntimeStatus(service,{...node,ip:"192.0.2.9"},now),"ip-mismatch");
 assert.equal(serviceRuntimeStatus(service,{...node,lastHeartbeat:{}},now),"unverified");
 for (const [observed, expected] of [["stopped","offline"],["running","running-unverified"],["unhealthy","unhealthy"],["starting","starting"]]) {
  assert.equal(serviceRuntimeStatus(service,{...node,lastHeartbeat:{...node.lastHeartbeat,serviceRuntime:{[id]:observed}}},now),expected);
 }
 assert.equal(serviceRuntimeStatus(service,{...node,lastHeartbeat:{...node.lastHeartbeat,serviceRuntime:{}}},now),"offline");
 assert.equal(serviceRuntimeStatus(service,{...node,lastHeartbeat:{serviceRuntimeComplete:true}},now),"offline");
 assert.equal(serviceRuntimeStatus(service,{...node,lastHeartbeat:{...node.lastHeartbeat,serviceRuntimeComplete:false}},now),"unverified");
 assert.equal(serviceRuntimeStatus({...service,status:"installing"},null,now),"installing");
 assert.equal(service.status,"online","runtime read must not mutate lifecycle state");
});

test("live service list and detail preserve stored status and expose node-offline",async()=>{
 const id=new Types.ObjectId("6b28fee8670d33e45ff9aec4"), nodeId=new Types.ObjectId(), ownerId=new Types.ObjectId();
 const row={_id:id,nodeId,ownerId,status:"online",type:"minecraft",toObject(){return {...this};}};
 const svc=new ServicesService({find:()=>({populate:()=>({limit:async()=>[row]})}),findById:async()=>row},{},{get:async()=>({online:false,status:"active"})},{});
 const actor={id:String(ownerId),role:"customer"};
 const [listed]=await svc.listLive(actor);
 const detail=await svc.getLive(String(id),actor);
 assert.equal(listed.runtimeStatus,"node-offline");
 assert.equal(detail.runtimeStatus,"node-offline");
 assert.equal(row.status,"online");
});

test("Minecraft custom address names are constrained to the managed suffix",()=>{
 const {customMinecraftHostname}=require("../apps/api/dist/modules/domains/minecraft-aliases.service.js");
 assert.equal(customMinecraftHostname("OakMC","play.cyou"),"oakmc.play.cyou");
 for(const name of ["other.example","evil/host","x:4001","-bad","bad-","www","panel","a".repeat(64)]){
  assert.throws(()=>customMinecraftHostname(name,"play.cyou"));
 }
});

test("atomic slot reservations cap concurrent custom addresses at one per service",async()=>{
 const {MinecraftAliasesService}=require("../apps/api/dist/modules/domains/minecraft-aliases.service.js");
 const rows=[];
 const model={createIndexes:async()=>{},collection:{indexes:async()=>[]},create:async data=>{
  if(rows.some(r=>r.hostname===data.hostname||String(r.serviceId)===String(data.serviceId))) throw Object.assign(Error("duplicate"),{code:11000});
  rows.push(data);return data;
 },exists:async query=>rows.some(r=>Object.entries(query).every(([k,v])=>String(r[k])===String(v)))};
 const svc=new MinecraftAliasesService(model,{});
 const ownerId=new Types.ObjectId(), serviceId=new Types.ObjectId();
 const results=await Promise.allSettled(["a","b","c","d"].map(name=>svc.reserve({ownerId,serviceId,hostname:name+".play.cyou"})));
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 assert.equal(rows.length,1);
 assert.equal((await svc.reserve({ownerId,serviceId:new Types.ObjectId(),hostname:"e.play.cyou"})).slot,0);
 await assert.rejects(svc.reserve({ownerId,serviceId:new Types.ObjectId(),hostname:rows[0].hostname}),/allocated/);
});

test("Minecraft alias removal deletes only CNAME and SRV records carrying its own marker",async()=>{
 const {MinecraftAliasesService}=require("../apps/api/dist/modules/domains/minecraft-aliases.service.js");
 const row={_id:new Types.ObjectId(),hostname:"oakmc.play.cyou",zoneId:"zone",serviceId:new Types.ObjectId()};
 const calls=[];
 const svc=new MinecraftAliasesService({db:{collection:()=>({updateOne:async()=>{}})},deleteOne:async()=>calls.push("release")},{minecraftDnsCredentialsFor:async(hostname,zoneId)=>{assert.equal(hostname,row.hostname);assert.equal(zoneId,row.zoneId);return {zoneId:"zone",domain:"play.cyou",token:"secret"};}});
 const deleted=new Set();
 svc.records=async (_cfg,name)=>[
  {id:"owned-"+name,type:name.startsWith("_")?"SRV":"CNAME",comment:"nimbus-minecraft:"+row._id},
  {id:"unrelated",type:"CNAME",comment:"different"},
 ].filter(record=>!deleted.has(record.id));
 svc.cf=async (_cfg,path,method)=>{calls.push(method+":"+path);deleted.add(path.slice(1));};
 await svc.cleanup(row);
 assert.deepEqual(calls,["DELETE:/owned-oakmc.play.cyou","DELETE:/owned-_minecraft._tcp.oakmc.play.cyou","release"]);
});

test("Minecraft alias endpoint refuses unowned service before DNS access",async()=>{
 const {MinecraftAliasesService}=require("../apps/api/dist/modules/domains/minecraft-aliases.service.js");
 const ownerId=new Types.ObjectId(),serviceId=new Types.ObjectId();
 const svc=new MinecraftAliasesService({db:{collection:()=>({findOne:async filter=>{
  assert.equal(String(filter.ownerId),String(ownerId));assert.equal(String(filter._id),String(serviceId));assert.equal(filter.type,"minecraft");return null;
 }})}},{minecraftDnsCredentials:async()=>assert.fail("must not read credentials")});
 await assert.rejects(svc.create(String(serviceId),String(ownerId),"oakmc"),/Minecraft service not found/);
});

test("custom Minecraft alias creates DNS-only CNAME and SRV for the leased port",async()=>{
 const {MinecraftAliasesService}=require("../apps/api/dist/modules/domains/minecraft-aliases.service.js");
 const ownerId=new Types.ObjectId(),serviceId=new Types.ObjectId(),nodeId=new Types.ObjectId(),allocationId=new Types.ObjectId(),aliasId=new Types.ObjectId();
 const sent=[];
 const service={_id:serviceId,ownerId,nodeId,subscriptionStatus:"active"};
 const model={updateOne:async()=>({modifiedCount:1}),db:{collection:name=>name==="nodes"?{findOne:async()=>({ip:"192.0.2.10"})}:{updateOne:async()=>({modifiedCount:1})}}};
 const svc=new MinecraftAliasesService(model,{minecraftDnsCredentials:async()=>({domain:"play.cyou",zoneId:"zone",token:"secret"})});
 svc.ownedService=async()=>service;
 svc.allocation=async()=>({_id:allocationId,hostname:"play.example.org",port:4001});
 svc.resolveTarget=async()=>["192.0.2.10"];
 svc.reserve=async data=>({...data,_id:aliasId});
 svc.records=async()=>[];
 svc.cf=async(_config,path,method,body)=>{assert.equal(method,"POST");sent.push(body);return {...body,id:"record"}};
 svc.list=async()=>({ok:true});
 assert.deepEqual(await svc.create(String(serviceId),String(ownerId),"okmc"),{ok:true});
 assert.deepEqual(sent,[{type:"CNAME",name:"okmc.play.cyou",content:"play.example.org",proxied:false,ttl:60,comment:"nimbus-minecraft:"+aliasId},
 {type:"SRV",name:"_minecraft._tcp.okmc.play.cyou",data:{priority:0,weight:0,port:4001,target:"play.example.org"},ttl:60,comment:"nimbus-minecraft:"+aliasId}]);
 svc.resolveTarget=async()=>["192.0.2.99"];
 await assert.rejects(svc.create(String(serviceId),String(ownerId),"bad"),/does not resolve/);
});

test("a port with an uncleared custom alias is skipped by automatic Minecraft allocation",async()=>{
 const blocked=new Types.ObjectId(),free=new Types.ObjectId(),id=new Types.ObjectId(),nodeId=new Types.ObjectId();
 const updates=[];
 const pool={findOne:async()=>null,find:()=>({sort:()=>({limit:()=>({toArray:async()=>[{_id:blocked,port:4001},{_id:free,port:4002}]})})}),updateOne:async(filter)=>{updates.push(String(filter._id));return {modifiedCount:1}}};
 const svc=new ServicesService({db:{collection:name=>name==="minecraft_aliases"?{findOne:async filter=>String(filter.allocationId)===String(blocked)?{}:null}:pool}},{},{},{});
 assert.equal(await svc.minecraftAllocation({_id:id,nodeId,type:"minecraft",dockerImage:"itzg/minecraft-server:java21"}),4002);
 assert.deepEqual(updates,[String(free)]);
});

test("allocation replacement cannot be queued by customers or release without verified absence", async () => {
  const f = fixture(async()=>({}));
  await assert.rejects(f.service.replaceAllocation(id,id,{id:"customer",role:"customer"}),/Administrator required/);
  await assert.rejects(f.service.switchAllocationAfterAbsence({...f.row,replacementAllocationId:id,containerAbsentVerified:false}),/absence not verified/);
  assert.equal(f.calls.includes("allocations"),false);
});

test("verified port swap claims new allocation before releasing old TCP leases", async () => {
  const target=new Types.ObjectId(), nodeId=new Types.ObjectId(), serviceId=new Types.ObjectId();
  const order=[];
  const model={db:{collection:name=>name==="minecraft_aliases" ? {findOne:async()=>null} : {
    updateOne:async(filter)=>{assert.equal(String(filter._id),String(target));order.push("claim");return {matchedCount:1};},
    updateMany:async(filter)=>{assert.equal(String(filter._id.$ne),String(target));assert.equal(String(filter.serviceId),String(serviceId));order.push("release");}
  }}};
  const svc=new ServicesService(model,{}, {get:async()=>({ip:"192.0.2.10"})}, {});
  const row={_id:serviceId,nodeId,replacementAllocationId:String(target),containerAbsentVerified:true,save:async()=>{order.push("save");}};
  await svc.switchAllocationAfterAbsence(row);
  assert.deepEqual(order,["claim","release","save"]);
  assert.equal(row.primaryAllocationId,String(target));
  assert.equal(row.replacementAllocationId,undefined);
});



test("Minecraft DNS cleanup retains alias until both owned records are confirmed absent",async()=>{
 const {MinecraftAliasesService}=require("../apps/api/dist/modules/domains/minecraft-aliases.service.js");
 const row={_id:new Types.ObjectId(),hostname:"oakmc.play.cyou",zoneId:"zone",serviceId:new Types.ObjectId()};
 let released=false, cleared=false;
 const svc=new MinecraftAliasesService({db:{collection:()=>({updateOne:async()=>{cleared=true;}})},deleteOne:async()=>{released=true;}},{minecraftDnsCredentialsFor:async()=>({zoneId:"zone",domain:"play.cyou",token:"secret"})});
 svc.records=async (_cfg,name)=>[{id:name,type:name.startsWith("_")?"SRV":"CNAME",comment:"nimbus-minecraft:"+row._id}];
 svc.cf=async()=>({id:"acknowledged-but-still-present"});
 await assert.rejects(svc.cleanup(row),/could not yet be confirmed/);
 assert.equal(released,false);
 assert.equal(cleared,false);
});

test("service DNS cleanup checks the specifically deleted service and retries outstanding claims",async()=>{
 const {MinecraftAliasesService}=require("../apps/api/dist/modules/domains/minecraft-aliases.service.js");
 const serviceId=new Types.ObjectId(),row={_id:new Types.ObjectId()};let pending=true;
 const svc=new MinecraftAliasesService({findOne:filter=>{assert.equal(String(filter.serviceId),String(serviceId));return {sort:async()=>pending?row:null};},exists:async filter=>{assert.equal(String(filter.serviceId),String(serviceId));return pending;}},{});
 svc.removeClaim=async id=>{assert.equal(id,row._id);return false;};
 assert.equal(await svc.removeForService(String(serviceId)),false);
 svc.removeClaim=async()=>{pending=false;return true;};
 assert.equal(await svc.removeForService(String(serviceId)),true);
 assert.equal(await svc.removeForService(String(serviceId)),true);
});

test("Minecraft service deletion retains the allocation and retries when DNS cleanup is pending, even after three attempts",async()=>{
 const f=fixture(async()=>({status:"deleted",dataRetained:true,absenceVerified:true}),{type:"minecraft",deletionAttempts:4});
 f.service.minecraftAliases={removeForService:async serviceId=>{assert.equal(serviceId,id);f.calls.push("dns");return false;}};
 await f.service.runDeletionQueue();
 assert.deepEqual(f.calls,["/services/"+id+"/delete","dns"]);
 assert.ok(f.writes.some(w=>w.update.$set?.deletionError?.includes("DNS removal pending")&&w.update.$set.deletionNextAttemptAt instanceof Date));
});

test("Minecraft service deletion finalizes only after managed DNS is confirmed removed",async()=>{
 const f=fixture(async()=>assert.fail("remote deletion already verified"),{type:"minecraft",deletionVerifiedAt:new Date()});
 f.service.minecraftAliases={removeForService:async()=>{f.calls.push("dns");return true;}};
 await f.service.runDeletionQueue();
 assert.deepEqual(f.calls,["dns","allocations","record"]);
});


test("direct address deletion retries a partial Cloudflare failure without deleting unrelated records",async()=>{
 const {MinecraftAliasesService}=require("../apps/api/dist/modules/domains/minecraft-aliases.service.js");
 const row={_id:new Types.ObjectId(),hostname:"oakmc.play.cyou",zoneId:"zone",serviceId:new Types.ObjectId(),ownerId:new Types.ObjectId()};
 let exists=true,failed=true;const calls=[];
 const records=[
  {name:row.hostname,type:"CNAME",id:"cname",comment:"nimbus-minecraft:"+row._id},
  {name:"_minecraft._tcp."+row.hostname,type:"SRV",id:"srv",comment:"nimbus-minecraft:"+row._id},
  {name:"_minecraft._tcp."+row.hostname,type:"SRV",id:"manual",comment:"manual"},
 ];
 const model={
  findOneAndUpdate:async(_query,update)=>{Object.assign(row,update.$set);return row;},
  updateOne:async(filter,update)=>{assert.equal(filter.leaseUntil,row.leaseUntil);if(update.$unset?.leaseUntil==="")delete row.leaseUntil;},
  exists:async()=>exists,
  deleteOne:async filter=>{assert.equal(filter.leaseUntil,row.leaseUntil);exists=false;return {deletedCount:1};},
  db:{collection:()=>({updateOne:async()=>{}})}
 };
 const svc=new MinecraftAliasesService(model,{minecraftDnsCredentialsFor:async()=>({zoneId:"zone",domain:"play.cyou",token:"secret"})});
 svc.records=async(_config,name)=>records.filter(r=>r.name===name);
 svc.cf=async(_config,path,method)=>{assert.equal(method,"DELETE");calls.push(path);if(path==="/srv"&&failed)throw Error("Cloudflare unavailable");const index=records.findIndex(r=>"/"+r.id===path);assert.ok(index>=0);records.splice(index,1);};
 assert.equal(await svc.removeClaim(row._id,row.ownerId),false);
 assert.equal(exists,true);assert.equal(row.state,"removing");assert.equal(row.leaseUntil,undefined);
 failed=false;
 assert.equal(await svc.removeClaim(row._id,row.ownerId),true);
 assert.equal(exists,false);assert.deepEqual(calls,["/cname","/srv","/srv"]);
 assert.deepEqual(records.map(r=>r.id),["manual"]);
});

test("bulk IP editing preserves assigned ports, leases, hostnames and reservations",async()=>{
 const {AllocationsService}=await import("../apps/api/dist/modules/allocations/allocations.service.js");
 const id="6b28fee8670d33e45ff9aec4", id2="6b28fee8670d33e45ff9aec5";
 const record={_id:id,ip:"192.0.2.1",nodeId:"node",port:4001,serviceId:"leased",hostname:"play.example.com",managedDns:true,reserved:false};
 const model={findById:async id=>id===record._id?record:null,updateOne:async(filter,update)=>{
  assert.equal(filter._id,id);assert.deepEqual(update.$set,{ip:"192.0.2.2",managedDns:false});
  assert.equal(update.$push.history.action,"bulk-ip");
  Object.assign(record,update.$set);return {matchedCount:1};
 }};
 const svc=new AllocationsService(model,{log:async()=>{}},{});
 const result=await svc.bulkEditIp([id,id,id2],"192.0.2.2","admin");
 assert.deepEqual(result.updated,[id]);assert.equal(result.skipped[0].id,id2);
 assert.equal(record.serviceId,"leased");assert.equal(record.port,4001);assert.equal(record.hostname,"play.example.com");
 assert.deepEqual((await svc.bulkEditIp([id],"192.0.2.2","admin")).unchanged,[id]);
 await assert.rejects(svc.bulkEditIp([id],"bad-ip","admin"),/valid IPv4/);
 await assert.rejects(svc.bulkEditIp(["invalid"],"192.0.2.2","admin"),/valid allocation IDs/);
});
test("previous heartbeat cannot override a newer confirmed start or stop",async()=>{
 const {serviceRuntimeStatus}=await import("../apps/api/dist/modules/services/services.service.js");
 const now=Date.now(),id="abc";
 const node={status:"active",online:true,lastHeartbeatAt:new Date(now-5000),ip:"192.0.2.1",lastHeartbeat:{serviceRuntimeComplete:true,serviceRuntime:{[id]:"healthy"},publicIpv4:"192.0.2.1",publicIpSource:"aws-imdsv2"}};
 const service={_id:id,type:"minecraft",status:"offline",activity:[{at:new Date(now-1000),action:"stop.confirmed",ok:true}]};
 assert.equal(serviceRuntimeStatus(service,node,now),"offline");
 const start={...service,status:"online",activity:[{at:new Date(now-1000),action:"start.confirmed",ok:true}]};
 assert.equal(serviceRuntimeStatus(start,{...node,lastHeartbeat:{...node.lastHeartbeat,serviceRuntime:{}}},now),"running-unverified");
 assert.equal(serviceRuntimeStatus(start,{...node,lastHeartbeatAt:new Date(now)},now),"healthy");
});

test("automatic Minecraft service labels are short, stable and have no mc prefix or raw service ID",()=>{
 const {automaticMinecraftLabel,customMinecraftHostname}=require("../apps/api/dist/modules/domains/minecraft-aliases.service.js");
 const id="6b2cc823b0b7dac2a7c03235",label=automaticMinecraftLabel(id);
 assert.match(label,/^[a-z0-9]{8}$/);
 assert.equal(automaticMinecraftLabel(id),label);
 assert.notEqual(automaticMinecraftLabel(id,1),label);
 assert.notEqual(automaticMinecraftLabel("6b2cc823b0b7dac2a7c03236"),label);
 assert.equal(customMinecraftHostname(label,"avenzo.cyou"),label+".avenzo.cyou");
});

test("pending Minecraft addresses use a short fallback only for confirmed collisions and preserve requested names",async()=>{
 const {MinecraftAliasesService,automaticMinecraftLabel}=require("../apps/api/dist/modules/domains/minecraft-aliases.service.js");
 const {ConflictException,BadRequestException}=require("@nestjs/common");
 const id="6b2cc823b0b7dac2a7c03235",owner="6b2cc823b0b7dac2a7c03236";
 const row={_id:id,ownerId:owner};const calls=[],errors=[];
 let existing=null,reserved=false;
 const collection={findOneAndUpdate:async()=>row,updateOne:async(_f,u)=>{errors.push(u);}};
 const svc=new MinecraftAliasesService({db:{collection:()=>collection},findOne:async()=>existing,exists:async()=>reserved},{minecraftDnsCredentials:async()=>({domain:"avenzo.cyou"})});
 svc.allocation=async()=>({hostname:"node.avenzo.cyou",history:[{action:"bulk"}]});
 svc.create=async(_id,_owner,label)=>{calls.push(label);if(calls.length===1)throw new ConflictException("That DNS name is already in use");};
 await svc.provisionPending();
 assert.deepEqual(calls,[automaticMinecraftLabel(id),automaticMinecraftLabel(id,1)]);
 calls.length=0;row.subdomain="oakmc";
 await svc.provisionPending();
 assert.deepEqual(calls,["oakmc"]);assert.equal(errors.length,1);
 calls.length=0;delete row.subdomain;
 svc.create=async(_id,_owner,label)=>{calls.push(label);throw new BadRequestException("DNS write ambiguous");};
 await svc.provisionPending();
 assert.deepEqual(calls,[automaticMinecraftLabel(id)]);
 calls.length=0;reserved=true;
 svc.create=async(_id,_owner,label)=>{calls.push(label);throw new ConflictException("That DNS name is already in use");};
 await svc.provisionPending();
 assert.deepEqual(calls,[automaticMinecraftLabel(id)]);
 calls.length=0;existing={_id:"existing-alias"};
 await svc.provisionPending();
 assert.deepEqual(calls,[]);
});

test("Minecraft reuses an existing service lease or asks for exactly one automatic lease when no pool port is free", async () => {
 const serviceId=new Types.ObjectId(),nodeId=new Types.ObjectId();
 const row={_id:serviceId,nodeId,type:"minecraft",dockerImage:"itzg/minecraft-server:java21"};
 let assigned={port:4001}, calls=0;
 const pool={findOne:async()=>assigned,find:()=>({sort:()=>({limit:()=>({toArray:async()=>[]})})})};
 const svc=new ServicesService({db:{collection:()=>pool}},{},{},{},{},{createMinecraftLease:async(n,s)=>{calls++;assert.equal(n,String(nodeId));assert.equal(s,serviceId);return 4002;}});
 assert.equal(await svc.minecraftAllocation(row),4001);
 assert.equal(calls,0);
 assigned=null;
 assert.equal(await svc.minecraftAllocation(row),4002);
 assert.equal(calls,1);
});

test("automatic allocation creates only one leased TCP port, skips existing ports and refuses an unverified node",async()=>{
 const {AllocationsService}=require("../apps/api/dist/modules/allocations/allocations.service.js");
 const {env}=require("../apps/api/dist/config/env.js");
 const nodeId=new Types.ObjectId(),serviceId=new Types.ObjectId(),created=[];
 let node={_id:nodeId,ip:"192.0.2.10",gameIngressHostname:"game.example.org",lastHeartbeat:{publicIpv4:"192.0.2.10",publicIpSource:"aws-imdsv2"}};
 const model={createIndexes:async()=>{},db:{collection:()=>({findOne:async()=>node})},findOne:async()=>null,find:async()=>[{port:env.portRangeStart}],create:async data=>{created.push(data);return {...data,_id:new Types.ObjectId()};}};
 const svc=new AllocationsService(model,{log:async()=>{}},{});
 assert.equal(await svc.createMinecraftLease(String(nodeId),serviceId),env.portRangeStart+1);
 assert.equal(created.length,1);assert.equal(created[0].serviceId,serviceId);assert.equal(created[0].protocol,"tcp");
 node={...node,lastHeartbeat:{publicIpv4:"192.0.2.11",publicIpSource:"aws-imdsv2"}};
 await assert.rejects(svc.createMinecraftLease(String(nodeId),serviceId),/Verify the compute node/);
 assert.equal(created.length,1);
});

test("address replacement validates collisions before removing the current DNS reservation",async()=>{
 const {MinecraftAliasesService}=require("../apps/api/dist/modules/domains/minecraft-aliases.service.js");
 const ownerId=new Types.ObjectId(),serviceId=new Types.ObjectId(),nodeId=new Types.ObjectId(),oldId=new Types.ObjectId(),newId=new Types.ObjectId(),allocationId=new Types.ObjectId();
 let occupied=true;const events=[];
 const model={findOne:async()=>({_id:oldId,hostname:"old.play.cyou"}),countDocuments:async()=>1,exists:async()=>occupied,updateOne:async()=>({modifiedCount:1}),db:{collection:name=>name==="nodes"?{findOne:async()=>({ip:"192.0.2.10"})}:{updateOne:async()=>({modifiedCount:1})}}};
 const svc=new MinecraftAliasesService(model,{minecraftDnsCredentials:async()=>({domain:"play.cyou",zoneId:"zone",token:"secret"})});
 svc.ownedService=async()=>({_id:serviceId,ownerId,nodeId,subscriptionStatus:"active"});
 svc.allocation=async()=>({_id:allocationId,hostname:"game.example.org",port:4001});
 svc.resolveTarget=async()=>["192.0.2.10"];svc.records=async()=>[];
 svc.removeClaim=async(id,owner)=>{assert.equal(id,oldId);assert.equal(owner,ownerId);events.push("remove");return true;};
 svc.reserve=async data=>{events.push("reserve");assert.equal(data.allocationId,allocationId);return {...data,_id:newId};};
 svc.cf=async(_c,_p,_m,body)=>({...body,id:"record"});
 svc.list=async()=>({ok:true});
 await assert.rejects(svc.create(String(serviceId),String(ownerId),"new",String(oldId)),/already in use/);
 assert.deepEqual(events,[]);
 occupied=false;
 assert.deepEqual(await svc.create(String(serviceId),String(ownerId),"new",String(oldId)),{ok:true});
 assert.deepEqual(events,["remove","reserve"]);
});

test("manual allocation hostname is used directly without generating an extra DNS alias",async()=>{
 const {MinecraftAliasesService}=require("../apps/api/dist/modules/domains/minecraft-aliases.service.js");
 const row={_id:new Types.ObjectId(),ownerId:new Types.ObjectId()};
 const writes=[],creates=[];
 const collection={findOneAndUpdate:async()=>row,updateOne:async(_f,u)=>writes.push(u)};
 const svc=new MinecraftAliasesService({db:{collection:()=>collection},findOne:async()=>null},{minecraftDnsCredentials:async()=>({domain:"avenzo.cyou"})});
 svc.allocation=async()=>({hostname:"best.avenzo.cyou",port:4002,history:[{action:"allocate"}]});
 svc.create=async(...args)=>creates.push(args);
 await svc.provisionPending();
 assert.equal(creates.length,0);
 assert.equal(writes[0].$set.minecraftAddressPending,false);
 row.subdomain="best";
 await svc.provisionPending();
 assert.equal(creates.length,0);
 row.subdomain="requested";
 await svc.provisionPending();
 assert.equal(creates[0][2],"requested");
});

test("explicit alias removal cancels future automatic provisioning",async()=>{
 const {MinecraftAliasesService}=require("../apps/api/dist/modules/domains/minecraft-aliases.service.js");
 const serviceId=new Types.ObjectId(),ownerId=new Types.ObjectId(),aliasId=new Types.ObjectId();
 const writes=[];
 const svc=new MinecraftAliasesService({exists:async()=>true,db:{collection:()=>({updateOne:async(f,u)=>writes.push({f,u})})}},{});
 svc.ownedService=async()=>({_id:serviceId,ownerId});
 svc.removeClaim=async()=>true;
 svc.list=async()=>({used:0});
 assert.deepEqual(await svc.remove(String(serviceId),String(ownerId),String(aliasId)),{used:0});
 assert.equal(writes[0].u.$set.minecraftAddressPending,false);
 assert.equal(writes[0].u.$unset.subdomain,"");
});
