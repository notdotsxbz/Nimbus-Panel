import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
require("reflect-metadata");
const {ProtectionService,ProtectionController,issueClearance,validClearance,machineRoute,discordMachineRoute}=require("../apps/api/dist/modules/protection/protection.module.js");
const {syncCloudflareProtection}=require("../apps/api/dist/modules/protection/cloudflare.js");
const {requestProtection}=require("../apps/api/dist/common/request-protection.js");
const express=require("express");
const {once}=require("node:events");
const {env}=require("../apps/api/dist/config/env.js");
const actor={id:"admin",role:"admin"};
function fixture(){
  let row=null; const logs=[];
  const collection={async findOne(){return row;},async updateOne(_filter,update){row={...row,...update.$set};return {modifiedCount:1};}};
  const integrations={async captchaCredentials(){return {enabled:true,siteKey:"site",secret:"secret"};},async cloudflareCredentials(){return {token:"token",zoneId:"zone"};}};
  const svc=new ProtectionService({collection:()=>collection},integrations,{async log(entry){logs.push(entry);}});
  return {svc,logs,integrations};
}
test("signed clearance expires and cannot be forged or reused across activations",()=>{
  const now=Date.now();const value=issueClearance("first",now);
  assert.equal(validClearance("nimbus_clearance="+value,"first",now),true);
  assert.equal(validClearance("nimbus_clearance="+value+"x","first",now),false);
  assert.equal(validClearance("nimbus_clearance="+value,"second",now),false);
  assert.equal(validClearance("nimbus_clearance="+value,"first",now+7200000),false);
  assert.equal(validClearance(undefined,"first",now),false);
});
test("ON and OFF change live HTTP access, verification, edge rule, and audit", async()=>{
  const f=fixture(), original=global.fetch; let edgeRule=null;let challengeUsed=false;let rejectEdge=false;
  global.fetch=async(url,init={})=>{
    if(String(url).includes("siteverify")){
      const body=JSON.parse(init.body);
      const success=body.response==="legitimate"&&!challengeUsed; if(success)challengeUsed=true;
      return Response.json({success,action:"under-attack",hostname:new URL(env.webUrl).hostname});
    }
    if(rejectEdge)return Response.json({success:false},{status:403});
    if(String(url).endsWith("/zones/zone"))return Response.json({success:true,result:{name:new URL(env.webUrl).hostname}});
    if(String(url).includes("/dns_records?"))return Response.json({success:true,result:[{name:new URL(env.webUrl).hostname,type:"A",proxied:true}]});
    if(init.method==="GET")return edgeRule?Response.json({success:true,result:{id:"ruleset",rules:[edgeRule]}}):Response.json({success:false},{status:404});
    const body=JSON.parse(init.body);
    edgeRule={id:"rule",...(body.rules?.[0]??body)};
    return Response.json({success:true,result:{id:"ruleset",rules:[edgeRule]}});
  };
  const app=express();app.use(requestProtection());app.use(f.svc.middleware());app.use(express.json());
  app.get("/api/v1/protection/status",async(req,res)=>res.json(await f.svc.status(req.headers.cookie)));
  app.post("/api/v1/protection/verify",async(req,res)=>{try{res.json(await f.svc.verify(req.body.token,res));}catch(e){res.status(e.getStatus?.()??500).json({message:e.message});}});
  app.all(/^\/api\/v1\//,(_req,res)=>res.json({ok:true}));
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");const base="http://127.0.0.1:"+server.address().port;
  const get=(path,headers={})=>original(base+path,{headers});
  const verify=token=>original(base+"/api/v1/protection/verify",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token})});
  try{
    assert.equal((await get("/api/v1/auth/login")).status,200);
    await assert.rejects(f.svc.set(true,{...actor,role:"customer"}),/Administrator/);
    assert.equal((await f.svc.set(true,actor)).enabled,true);
    assert.equal(edgeRule.enabled,true);
    assert.equal((await get("/api/v1/auth/login")).status,403);
    assert.equal((await get("/api/v1/services")).status,403);
    assert.equal((await get("/api/v1/protection/admin")).status,403);
    assert.equal((await get("/api/v1/protection/status")).status,200);
    assert.equal((await get("/api/v1/operations/status")).status,200);
    assert.equal((await original(base+"/api/v1/operations/status",{method:"HEAD"})).status,200);
    assert.equal((await original(base+"/api/v1/operations/status",{method:"POST"})).status,403);
    assert.equal((await get("/api/v1/operations/status/extra")).status,403);
    assert.equal((await get("/api/v1/operations/templates")).status,403);
    assert.equal((await get("/api/v1/portal/intro")).status,200);
    assert.equal((await get("/api/v1/portal/intro/media/video/12345678-1234-4123-8123-123456789abc")).status,200);
    assert.equal((await get("/api/v1/portal/intro/settings")).status,403);
    assert.equal((await get("/api/v1/portal/intro/uploads/video")).status,403);
    assert.equal((await verify("invalid")).status,400);
    const success=await verify("legitimate");assert.equal(success.status,200);
    const header=success.headers.get("set-cookie");assert.match(header,/HttpOnly/i);assert.match(header,/SameSite=Lax/i);
    const cookie=header.split(";")[0];
    assert.equal((await get("/api/v1/services",{cookie})).status,200);
    assert.equal((await get("/api/v1/services",{cookie:cookie+"x"})).status,403);
    assert.equal((await verify("legitimate")).status,400);
    rejectEdge=true;await assert.rejects(f.svc.set(false,actor),/Cloudflare rule update failed/);
    assert.equal((await f.svc.adminStatus()).enabled,true);
    rejectEdge=false;assert.equal((await f.svc.set(false,actor)).enabled,false);
    assert.equal(edgeRule.enabled,false);assert.equal((await get("/api/v1/services")).status,200);
    await f.svc.set(true,actor);assert.equal((await get("/api/v1/services",{cookie})).status,403);
    assert.ok(f.logs.some(x=>x.action==="platform.protection.enabled"));
    assert.ok(f.logs.some(x=>x.action==="platform.protection.disabled"));
    assert.ok(f.logs.some(x=>x.action==="platform.protection.edge.failed"));
    for(let i=0;i<12;i++)await verify("invalid");
    assert.equal((await verify("invalid")).status,429);
  }finally{global.fetch=original;server.close();await once(server,"close");}
});
test("machine exceptions are narrow, administrator endpoints carry role metadata",()=>{
  assert.equal(machineRoute("PUT","/api/v1/nodes/agent/heartbeat"),true);
  assert.equal(machineRoute("GET","/api/v1/nodes/agent/heartbeat"),false);
  assert.equal(machineRoute("POST","/api/v1/external/services/a/power/start"),true);
  assert.equal(machineRoute("POST","/api/v1/external/services/a/power/start/extra"),false);
  assert.deepEqual(Reflect.getMetadata("nimbus:roles",ProtectionController.prototype.set),["owner","admin"]);
  assert.deepEqual(Reflect.getMetadata("nimbus:roles",ProtectionController.prototype.admin),["owner","admin"]);
});
test("authenticated Discord bridge works under attack without granting browser clearance",async()=>{
  const f=fixture(), token="test-bridge-secret-not-for-production";
  let configuredToken=token;
  f.integrations.discordBridgeToken=async()=>configuredToken;
  f.svc.state=async()=>({enabled:true,epoch:"test"});
  const app=express();
  app.use(requestProtection());
  app.use(f.svc.middleware());
  app.all(/^\/api\/v1\//,(_req,res)=>res.json({reachedRoute:true}));
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const base="http://127.0.0.1:"+server.address().port;
  const auth={authorization:"Bearer "+token,"x-discord-user-id":"123456789012345678"};
  const request=(path,method="GET",headers=auth)=>fetch(base+"/api/v1/"+path,{method,headers});
  try{
    for(const [method,path] of [
      ["GET","discord/account"],["GET","discord/servers"],["GET","discord/servers/Test%20Server/allocations"],
      ["GET","discord/servers/a/activity"],["GET","discord/servers/a/console"],
      ["POST","discord/servers/a/command"],["POST","discord/account/link/consume"],
      ["POST","discord/servers/a/files/upload"],["DELETE","discord/account/link"]
    ])assert.equal((await request(path,method)).status,200,path);
    for(const headers of [{}, {...auth,authorization:"Bearer wrong"}, {...auth,"x-discord-user-id":"invalid"}]){
      const response=await request("discord/account","GET",headers);
      assert.equal(response.status,403);assert.equal((await response.json()).code,"UNDER_ATTACK");
    }
    for(const [method,path] of [
      ["GET","discord-link"],["GET","auth/firebase-config"],["GET","admin/users"],
      ["GET","discord/servers/a/console/extra"],["POST","discord/account"],["GET","discord/unknown"]
    ])assert.equal((await request(path,method)).status,403,path);
    configuredToken=null;assert.equal((await request("discord/account")).status,403);
    configuredToken=token+"-rotated";assert.equal((await request("discord/account")).status,403);
    assert.equal(discordMachineRoute("GET","/api/v1/discord-link"),false);
  }finally{server.close();await once(server,"close");}
});
test("Cloudflare updates only Nimbus rule; preserve unrelated rules",async()=>{
  const calls=[];
  await syncCloudflareProtection({token:"t",zoneId:"z"},"panel.example.com",false,async(url,init)=>{
    calls.push({url,init});
    return Response.json({success:true,result:{id:"r",rules:[{id:"untouched",ref:"other",enabled:true},{id:"n",ref:"nimbus_under_attack",enabled:init.method==="GET"}]}});
  });
  assert.equal(calls.length,2);assert.equal(calls[1].init.method,"PATCH");
  assert.match(calls[1].url,/\/rulesets\/r\/rules\/n$/);
  const body=JSON.parse(calls[1].init.body);assert.equal(body.enabled,false);assert.match(body.expression,/panel\.example\.com/);
});
test("Cloudflare rejects DNS-only or mismatched panel host before writing rules",async()=>{
  let writes=0;
  const mock=async(url,init)=>{
    if(init.method!=="GET")writes++;
    if(String(url).endsWith("/zones/z"))return Response.json({success:true,result:{name:"example.com"}});
    return Response.json({success:true,result:[{name:"panel.example.com",proxied:false,type:"A"}]});
  };
  await assert.rejects(syncCloudflareProtection({token:"t",zoneId:"z"},"panel.example.com",true,mock),/proxied Cloudflare DNS/);
  await assert.rejects(syncCloudflareProtection({token:"t",zoneId:"z"},"panel.other.com",true,mock),/not in the connected/);
  assert.equal(writes,0);
});
