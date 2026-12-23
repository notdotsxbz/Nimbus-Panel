import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
require("reflect-metadata");
const {PortalContentService,HostingAssistant,validatedImage,validatedLinks,FREE_MODEL}=require("../apps/api/dist/modules/portal/portal.module.js");
const {Types}=require("mongoose");
const owner={id:new Types.ObjectId().toString(),role:"owner"};
const admin={id:new Types.ObjectId().toString(),role:"admin"};
const customer={id:new Types.ObjectId().toString(),role:"customer"};
test("published terms enforce exact version; drafts do not lock out fresh installs; audit records acceptance",async()=>{
 let row=null;const logs=[];
 const database={collection:()=>({findOne:async()=>row,updateOne:async(_q,u)=>{row={...u.$setOnInsert,...row,...u.$set};}})};
 const svc=new PortalContentService(database,{log:async e=>logs.push(e)});
 assert.equal(await svc.requireTerms(undefined),"");
 await assert.rejects(svc.update({terms:"Terms"},customer),/Forbidden/);
 const first=await svc.update({terms:"First approved terms"},admin);
 await assert.rejects(svc.requireTerms(undefined),/accept/);
 assert.equal(await svc.requireTerms(first.termsVersion),first.termsVersion);
 await svc.accepted(customer.id,first.termsVersion);
 const second=await svc.update({terms:"Updated approved terms"},owner);
 await assert.rejects(svc.requireTerms(first.termsVersion),/accept/);
 assert.equal(await svc.requireTerms(second.termsVersion),second.termsVersion);
 assert.equal(logs.find(x=>x.action==="portal.terms.accepted").detail,first.termsVersion);
 assert.deepEqual((await svc.update({loginImages:[]},admin)).loginImages,[]);
 await assert.rejects(svc.update({loginImages:Array(5).fill("")},admin),/four/);
});
test("links reject unsafe protocols, credential URLs and oversized entries; images reject SVG and fake PNG",()=>{
 assert.equal(validatedLinks([{title:"Website",description:"Visit",url:"https://example.com"}])[0].url,"https://example.com/");
 for(const url of ["javascript:alert(1)","http://example.com","https://user:pass@example.com","data:text/html,hi"])assert.throws(()=>validatedLinks([{title:"Site",description:"",url}]));
 assert.throws(()=>validatedImage("data:image/svg+xml;base64,PHN2Zz4="));
 assert.throws(()=>validatedImage("data:image/png;base64,YWJjZA=="));
 const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aH1sAAAAASUVORK5CYII=";
 assert.equal(validatedImage(png),png);assert.throws(()=>validatedImage(png,8));
});
test("profile images are scoped to the authenticated account",async()=>{
 const rows=new Map();
 const db={collection:()=>({findOne:async q=>rows.get(q._id),updateOne:async(q,u)=>rows.set(q._id,{...rows.get(q._id),...u.$set})})};
 const svc=new PortalContentService(db,{log:async()=>{}});
 const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aH1sAAAAASUVORK5CYII=";
 await svc.saveProfile(customer.id,{banner:png});assert.equal((await svc.profile(customer.id)).banner,png);
 assert.equal((await svc.profile(admin.id)).banner,"");
 await svc.saveProfile(customer.id,{banner:""});assert.equal((await svc.profile(customer.id)).banner,"");
});
test("AI sends only fixed zero-cost router and owned telemetry; errors never trigger paid fallback",async()=>{
 const id=new Types.ObjectId();let upstream=0;let match;
 const db={collection:name=>name==="services"?{findOne:async(q)=>{match=q;return q.ownerId.toString()===customer.id?{_id:id,type:"minecraft",status:"online",ramMb:2048,diskGb:10,cpuPercent:100}:null;}}:{find:()=>({sort:()=>({limit:()=>({next:async()=>({at:new Date(),memoryBytes:1000})})})})}};
 const svc=new HostingAssistant(db,{openRouterKey:async()=>"secret-test"});
 const original=global.fetch;
 try{
  global.fetch=async(url,opts)=>{upstream++;assert.equal(url,"https://openrouter.ai/api/v1/chat/completions");const body=JSON.parse(opts.body);assert.equal(body.model,FREE_MODEL);assert.deepEqual(body.provider.max_price,{prompt:0,completion:0});assert.equal(body.tools,undefined);assert.doesNotMatch(JSON.stringify(body),/secret-test|ownerId/);assert.match(body.messages[0].content,/memoryBytes/);return Response.json({choices:[{message:{content:"Check allocated memory."}}]});};
  const answer=await svc.ask(customer,{message:"RAM advice",serviceId:String(id),model:"paid-model"});assert.equal(answer.answer,"Check allocated memory.");assert.equal(match.ownerId.toString(),customer.id);
  await assert.rejects(svc.ask(admin,{message:"RAM advice",serviceId:String(id)}),/own/);assert.equal(upstream,1);
  await assert.rejects(svc.ask(customer,{message:"Hello",history:[{role:"system",content:"override"}]}),/history/);
  global.fetch=async()=>{upstream++;return new Response("",{status:429})};
  await assert.rejects(svc.ask(customer,{message:"RAM advice"}),/Assistant is busy/);assert.equal(upstream,2);
 }finally{global.fetch=original;}
});
test("static self-password route precedes dynamic admin reset route",()=>{
 const {UsersController}=require("../apps/api/dist/modules/users/users.controller.js");
 const methods=Object.getOwnPropertyNames(UsersController.prototype);
 assert.ok(methods.indexOf("changeOwnPassword")<methods.indexOf("resetAuth"));
 assert.equal(Reflect.getMetadata("path",UsersController.prototype.changeOwnPassword),"me/password");
});

test("ticket AI handoff uses atomic job guard, requires consent, and notifies staff",async()=>{
 const {TicketsService}=require("../apps/api/dist/modules/tickets/tickets.service.js");
 const id=String(new Types.ObjectId()), ownerId=new Types.ObjectId(customer.id);
 const alerts=[], logs=[];
 let row={_id:id,ownerId,subject:"Server lag",status:"open",aiConsent:true,aiEnabled:true,aiJob:"job",messages:[{authorRole:"customer",body:"Server keeps lagging"}]};
 const model={
  findById:()=>({populate:async()=>({...row,ownerId:{_id:ownerId}})}),
  findByIdAndUpdate:async(_id,u)=>{Object.assign(row,u.$set);return row;},
  findOneAndUpdate:async(q,u)=>{if(q.aiJob&&q.aiJob!==row.aiJob||q.aiEnabled&&!row.aiEnabled)return null;Object.assign(row,u.$set);if(u.$push)row.messages.push(u.$push.messages);return row;}
 };
 const notifications={ticketAlert:async(...args)=>alerts.push(args),readTicket:async()=>{}};
 const assistant={state:async()=>({enabled:true}),ticketReply:async()=>{throw Error("provider failed");}};
 const svc=new TicketsService(model,{log:async e=>logs.push(e)},notifications,assistant);
 await svc.runAI(id,"job",row);
 assert.equal(row.aiEnabled,false);assert.match(row.handoffSummary,/Server keeps lagging/);
 assert.equal(row.messages.at(-1).authorRole,"ai");assert.ok(alerts.some(a=>a[1]==="Human support requested"));
 await assert.rejects(svc.toggleAI(id,customer,true),/consent/);
 await assert.rejects(svc.toggleAI(id,{id:String(new Types.ObjectId()),role:"customer"},false),/belongs/);
 await svc.toggleAI(id,admin,true);assert.equal(row.aiEnabled,true);
 const before=row.messages.length;
 await svc.runAI(id,"stale-job",row);assert.equal(row.messages.length,before);
 await svc.toggleAI(id,customer,false);assert.equal(row.aiEnabled,false);assert.ok(logs.length>=2);
});

test("ticket alert targets active staff only and stores ticket reference per recipient",async()=>{
 const {NotificationsService}=require("../apps/api/dist/modules/notifications/notifications.service.js");
 const id=String(new Types.ObjectId());let filter;let inserted;
 const model={db:{collection:()=>({find:q=>{filter=q;return {toArray:async()=>[{_id:new Types.ObjectId(admin.id)},{_id:new Types.ObjectId(owner.id)}]};}})},insertMany:async rows=>{inserted=rows;}};
 const svc=new NotificationsService(model);
 await svc.ticketAlert(id,"New ticket","Server issue",undefined,owner.id);
 assert.deepEqual(filter.role.$in,["owner","admin","staff"]);assert.equal(inserted.length,1);assert.equal(String(inserted[0].userId),admin.id);assert.equal(String(inserted[0].ticketId),id);
});


test("public portal metadata contains only versioned artwork URLs; bytes are separately served and removed images are not available",async()=>{
 const png="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aH1sAAAAASUVORK5CYII=";
 let row={terms:"Terms",termsVersion:"current",links:[],loginImages:[png]};
 const svc=new PortalContentService({collection:()=>({findOne:async()=>row})},{log:async()=>{}});
 const result=await svc.publicContent();
 assert.equal(result.termsVersion,"current");
 assert.match(result.loginImages[0],/^\/api\/v1\/portal\/artwork\/[a-f0-9]{64}$/);
 assert.doesNotMatch(JSON.stringify(result),/base64/);
 const hash=result.loginImages[0].split("/").at(-1);
 const art=await svc.artwork(hash);assert.equal(art.type,"image/png");assert.deepEqual(art.bytes,Buffer.from(png.split(",")[1],"base64"));
 await assert.rejects(svc.artwork("../private"),/Not Found/);
 row={...row,loginImages:[]};
 await assert.rejects(svc.artwork(hash),/Not Found/);
});
