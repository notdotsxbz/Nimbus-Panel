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

test("notices target active customers or all active accounts, never arbitrary audiences",async()=>{
 const {NotificationsService}=require("../apps/api/dist/modules/notifications/notifications.service.js");
 let query,inserted;
 const svc=new NotificationsService({db:{collection:()=>({find:q=>{query=q;return {toArray:async()=>[{_id:new Types.ObjectId(customer.id)}]};}})},insertMany:async rows=>{inserted=rows;}});
 assert.deepEqual(await svc.broadcast(admin.id,{title:"Maintenance",body:"Server unavailable for an hour",type:"service",audience:"customers"}),{delivered:1});
 assert.equal(query.role,"customer");assert.deepEqual(query.suspended,{$ne:true});assert.equal(inserted[0].body,"Server unavailable for an hour");
 await svc.broadcast(admin.id,{title:"Notice",body:"Scheduled upgrade",audience:"all"});
 assert.equal(query.role,undefined);
 await assert.rejects(svc.broadcast(admin.id,{title:"Notice",body:"Scheduled upgrade",audience:"unknown"}),/audience/);
});

test("admin AI connection test uses only free routing and diagnoses provider errors",async()=>{
 const svc=new HostingAssistant({}, {openRouterKey:async()=>"test-key"});
 const original=global.fetch;
 try{
  global.fetch=async(_url,options)=>{
   const body=JSON.parse(options.body);
   assert.equal(body.model,FREE_MODEL);assert.equal(body.provider.data_collection,"deny");assert.deepEqual(body.provider.max_price,{prompt:0,completion:0});
   return Response.json({choices:[{message:{content:"Hello"}}]});
  };
  assert.deepEqual(await svc.test(),{ok:true});
  global.fetch=async()=>new Response("not exposed",{status:404});
  await assert.rejects(svc.test(),/No eligible free AI provider/);
  global.fetch=async()=>new Response("not exposed",{status:401});
  await assert.rejects(svc.test(),/refused the configured key/);
 }finally{global.fetch=original;}
});

test("Resend email OTP is opt-in, stored as a hash and consumed once; Discord takes precedence",async()=>{
 const {EmailOtp}=require("../apps/api/dist/modules/auth/email-otp.js");
 const previous={...process.env},original=global.fetch;
 const user={_id:new Types.ObjectId(),email:"customer@example.org",tokenVersion:2,registrationEmailOtpPending:true},sent=[];
 let row=null;
 const model={
  createIndexes:async()=>{},
  findOneAndUpdate:async(q,u)=>{
   if(q.userId){
    if(row&&row.sentAt>q.sentAt.$lte){const e=Error("duplicate");e.code=11000;throw e;}
    row={_id:new Types.ObjectId(),userId:q.userId,...u.$set};return row;
   }
   if(!row||row.challenge!==q.challenge||row.consumedAt||row.expiresAt<=new Date())return null;
   if(q.attempts&&row.attempts>=q.attempts.$lt)return null;
   if(q.otpHash&&row.otpHash!==q.otpHash)return null;
   if(u.$inc)row.attempts+=u.$inc.attempts;
   Object.assign(row,u.$set);return row;
  },
  updateOne:async(_q,u)=>Object.assign(row,u.$set),
 };
 const svc=new EmailOtp({findById:()=>({select:async()=>user}),updateOne:async()=>({matchedCount:1})},model,{emailOtpCredentials:async()=>({enabled:process.env.NIMBUS_EMAIL_OTP_ENABLED==="true",apiKey:process.env.RESEND_API_KEY,fromEmail:process.env.RESEND_FROM_EMAIL})});
 try{
  process.env.NIMBUS_EMAIL_OTP_ENABLED="false";
  process.env.RESEND_API_KEY="re_test";process.env.RESEND_FROM_EMAIL="verify@example.org";
  assert.equal(await svc.registrationChallenge(String(user._id)),null);
  process.env.NIMBUS_EMAIL_OTP_ENABLED="true";
  global.fetch=async(url,options)=>{assert.equal(url,"https://api.resend.com/emails");sent.push(JSON.parse(options.body));return Response.json({id:"message"});};
  const result=await svc.registrationChallenge(String(user._id));
  assert.equal(result.mfaMethod,"email");assert.equal(sent[0].to[0],user.email);
  const code=sent[0].text.match(/code is: (\d{6})/)[1];assert.notEqual(row.otpHash,code);assert.notEqual(row.challenge,result.challengeId);
  await assert.rejects(svc.registrationChallenge(String(user._id)),/Wait one minute/);
  await assert.rejects(svc.verify(result.challengeId,code==="000000"?"111111":"000000"),/Invalid verification/);
  assert.equal(await svc.verify(result.challengeId,code),user);
  assert.equal(user.registrationEmailOtpPending,false);
  await assert.rejects(svc.verify(result.challengeId,code),/expired/);
  user.discordMfaId="existing-factor";
  await assert.rejects(svc.registrationChallenge(String(user._id)),/Discord/);
 }finally{global.fetch=original;for(const key of ["NIMBUS_EMAIL_OTP_ENABLED","RESEND_API_KEY","RESEND_FROM_EMAIL"]){if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}}
});

test("enabling ticket AI immediately schedules an unanswered customer message",async()=>{
 const {TicketsService}=require("../apps/api/dist/modules/tickets/tickets.service.js");
 const ticket={_id:new Types.ObjectId(),ownerId:new Types.ObjectId(customer.id),status:"open",aiConsent:true,messages:[{authorRole:"customer",body:"Help"}]};
 const model={findById:()=>({populate:async()=>({...ticket,ownerId:{_id:ticket.ownerId}})}),findByIdAndUpdate:async(_id,u)=>({...ticket,...u.$set})};
 const svc=new TicketsService(model,{log:async()=>{}},{ticketAlert:async()=>{}},{state:async()=>({enabled:true})});
 let scheduled=0;svc.scheduleAI=async()=>{scheduled++;};
 await svc.toggleAI(String(ticket._id),admin,true);
 assert.equal(scheduled,1);
});

test("administrators can save encrypted Resend credentials, test, enable, disable and rotate without exposing secrets",async()=>{
 const {IntegrationsService}=require("../apps/api/dist/modules/integrations/integrations.service.js");
 const keys=["RESEND_API_KEY","RESEND_FROM_EMAIL","NIMBUS_EMAIL_OTP_ENABLED","NIMBUS_EMAIL_OTP_EMERGENCY_DISABLE"];
 const previous=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
 let row=null;
 const settings={findOne:()=>({lean:async()=>row}),updateOne:async(q,u)=>{
  if(row&&q.encryptedValue!==row.encryptedValue)return {matchedCount:0,upsertedCount:0};
  const existed=!!row;row={...row,...u.$set}; return {matchedCount:existed?1:0,upsertedCount:existed?0:1};
 }};
 const svc=new IntegrationsService(settings);
 try{
  for(const key of keys)delete process.env[key];
  assert.equal((await svc.emailOtpStatus()).enabled,false);
  const saved=await svc.saveEmailOtp({apiKey:"re_test_config",fromEmail:"verify@example.org",enabled:false},admin.id);
  assert.equal(saved.configured,true);assert.equal(saved.enabled,false);
  assert.doesNotMatch(JSON.stringify(saved),/re_test_config/);
  assert.doesNotMatch(row.encryptedValue,/re_test_config/);
  await assert.rejects(svc.saveEmailOtp({enabled:true},admin.id),/test email/);
  const snapshot=await svc.emailOtpCredentials();
  await svc.markEmailOtpTested(snapshot,admin.id);
  assert.equal((await svc.saveEmailOtp({enabled:true},admin.id)).enabled,true);
  await assert.rejects(svc.saveEmailOtp({apiKey:"re_other"},admin.id),/Disable/);
  process.env.NIMBUS_EMAIL_OTP_EMERGENCY_DISABLE="true";
  assert.equal((await svc.emailOtpCredentials()).enabled,false);
  assert.equal((await svc.emailOtpStatus()).storedEnabled,true);
  delete process.env.NIMBUS_EMAIL_OTP_EMERGENCY_DISABLE;
  assert.equal((await svc.saveEmailOtp({enabled:false},admin.id)).enabled,false);
  await svc.saveEmailOtp({apiKey:"re_other",templateId:"nimbus-register",otpVariable:"CODE"},admin.id);
  assert.equal((await svc.emailOtpStatus()).templateId,"nimbus-register");
  assert.equal((await svc.emailOtpStatus()).otpVariable,"CODE");
  assert.equal((await svc.emailOtpStatus()).testedAt,null);
  await assert.rejects(svc.markEmailOtpTested(snapshot,admin.id),/changed/);
  await assert.rejects(svc.saveEmailOtp({enabled:true},admin.id),/test email/);
 }finally{for(const key of keys){if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}}
});

test("only registration uses the server-verified animated OTP dialog",async()=>{
 const {readFileSync}=await import("node:fs");
 const web=path=>readFileSync(new URL("../apps/web/src/"+path,import.meta.url),"utf8");
 assert.doesNotMatch(web("app/login/page.tsx"),/useEmailOtpVerification/);assert.match(web("app/login/page.tsx"),/useDiscordOtpVerification/);
 for(const page of ["app/register/page.tsx"]){
  const source=web(page);assert.match(source,/useEmailOtpVerification\(\)/);assert.match(source,/\{emailOtpDialog\}/);assert.match(source,/verifyEmailOtp\)/);
 }
 const dialog=web("components/email-otp-verification.tsx");
 assert.match(dialog,/const endpoint=request.method==="email"\?"\/auth\/email-otp\/verify":"\/auth\/discord-mfa\/verify"/);
 assert.match(dialog,/await api.post<AuthSession>\(endpoint,/);
 assert.match(dialog,/OtpDominoSix/);assert.match(dialog,/OtpDominoEight/);assert.match(dialog,/showResend=\{false\}/);assert.match(dialog,/attempts=\{5\}/);
 assert.match(dialog,/setState|onVerified/);assert.match(web("components/otp-domino/OtpDomino.tsx"),/Incorrect code/);
 assert.match(web("app/globals.css"),/nimbus-otp-good/);assert.match(web("app/globals.css"),/nimbus-otp-bad/);
 assert.match(web("app/admin/portal/page.tsx"),/Resend · Email OTP/);
});

test("registration email OTP cannot be bypassed using normal Firebase login",async()=>{
 const {AuthController}=require("../apps/api/dist/modules/auth/auth.controller.js");
 const user={_id:new Types.ObjectId(),role:"customer",email:"customer@example.org",username:"testuser",firebaseUid:"uid",registrationEmailOtpPending:true};
 const svc=new AuthController({findByFirebaseUid:async()=>user,recordLogin:async()=>{},createSession:async()=>"session-id"},{signAsync:async()=>"session"},{captchaCredentials:async()=>({enabled:false}),verifyIdToken:async()=>({uid:"uid",email:user.email})},{log:async()=>{}},{loginChallenge:async()=>null},{assertAccess:async()=>{}},{requireTerms:async()=>"",accepted:async()=>{}},{registrationChallenge:async()=>{throw Error("Login must not send email")}});
 const res={cookie(){}};await assert.rejects(svc.firebaseLogin({idToken:"token"},res),/registration page/);
 user.registrationEmailOtpPending=false;
 assert.equal((await svc.firebaseLogin({idToken:"token"},res)).token,"session");
});

test("custom published Resend template uses the configured string OTP variable for the test email",async()=>{
 const {EmailOtp}=require("../apps/api/dist/modules/auth/email-otp.js");
 const original=global.fetch;
 const cfg={enabled:false,apiKey:"re_test",fromEmail:"verify@example.org",templateId:"nimbus-otp",otpVariable:"CODE"};
 let payload;
 const svc=new EmailOtp({findById:()=>({select:async()=>({email:"admin@example.org"})})},{},{emailOtpCredentials:async()=>cfg,markEmailOtpTested:async()=>({configured:true})});
 try{
  global.fetch=async(_url,options)=>{payload=JSON.parse(options.body);return Response.json({id:"message"});};
  await assert.rejects(svc.test(admin.id,{templateId:"wrong",otpVariable:"CODE",fromEmail:cfg.fromEmail}),/Saved email configuration differs/);
  assert.equal(payload,undefined);
  const result=await svc.test(admin.id,{templateId:cfg.templateId,otpVariable:"CODE",fromEmail:cfg.fromEmail});
  assert.equal(result.messageId,"message");assert.equal(result.sentTemplateId,cfg.templateId);assert.equal(result.deliveryMode,"template");
  assert.deepEqual(payload.template,{id:"nimbus-otp",variables:{CODE:"000000"}});
  assert.equal(payload.text,undefined);assert.match(payload.subject,/not a valid code/);
 }finally{global.fetch=original;}
});

test("Discord OAuth identifies only the consenting account, rejects tampered state, and still requires the DM setup challenge",async()=>{
 const {DiscordMfa}=require("../apps/api/dist/modules/auth/discord-mfa.js");
 const old=global.fetch;
 const u={_id:new Types.ObjectId(),tokenVersion:2};const config={clientId:"123456789012345678",clientSecret:"secret-for-test"};
 const mfa=new DiscordMfa({findById:()=>({select:async()=>u})},{},{},{discordOAuthCredentials:async()=>config,discordMfaToken:async()=>"bot",discordOAuthRedirect:()=>"https://example.org/account?discord_mfa=1"});
 let calls=0,setup;
 mfa.setup=async(...args)=>{setup=args;return {challengeId:"challenge"};};
 try{
   const start=await mfa.oauthStart(String(u._id));
   assert.equal(new URL(start.url).searchParams.get("scope"),"identify");
   global.fetch=async (url,options)=>{calls++;if(url.endsWith("/oauth2/token"))return Response.json({access_token:"test-access"});assert.equal(options.headers.Authorization,"Bearer test-access");return Response.json({id:"123456789012345679"});};
   await assert.rejects(mfa.oauthComplete(String(u._id),"code",start.state.slice(0,-1)+(start.state.endsWith("A")?"B":"A")),/expired|state/);
   assert.equal(calls,0);
   assert.equal((await mfa.oauthComplete(String(u._id),"code",start.state)).challengeId,"challenge");
   assert.deepEqual(setup,[String(u._id),"123456789012345679",false]);
 }finally{global.fetch=old;}
});

test("Discord bridge verifies service secret, requires fresh 2FA, binds one-time link and rejects another customer's server",async()=>{
 const {DiscordBridge}=require("../apps/api/dist/modules/discord-bridge/discord-bridge.module.js");
 const prev=process.env.PANEL_BRIDGE_TOKEN;process.env.PANEL_BRIDGE_TOKEN="a".repeat(48);
 const u={_id:new Types.ObjectId(),role:"customer",email:"c@example.org",username:"c",tokenVersion:2,discordMfaId:"123456789012345678"};
 const sid=String(new Types.ObjectId());let link=null,powerCalls=0;
 const match=q=>link&&(!q.discordId||q.discordId===link.discordId)&&(q.linked===undefined||q.linked===link.linked)&&(!q.codeHash||q.codeHash===link.codeHash)&&(!q.expiresAt||link.expiresAt>q.expiresAt.$gt);
 const model={updateOne:async(q,x)=>{link={_id:new Types.ObjectId(),...q,...x.$set};},findOne:async q=>match(q)?link:null,findOneAndUpdate:async(q,x)=>{if(!match(q))return null;Object.assign(link,x.$set);delete link.codeHash;return link;}};
 const service={get:async(id,actor)=>{assert.equal(actor.role,"customer");if(id!==sid)throw Error("not owned");return {_id:id};},power:async()=>{powerCalls++;return {status:"starting"};}};
 const bridge=new DiscordBridge(model,{findById:()=>({select:async()=>u})},service,{log:async()=>{}},{assertAccess:async()=>{}},{});
 try{
  await assert.rejects(bridge.authenticate("Bearer wrong",u.discordMfaId),/Invalid bridge credential/);
  assert.equal(await bridge.authenticate("Bearer "+"a".repeat(48),u.discordMfaId),u.discordMfaId);
  const actor={id:String(u._id),role:"customer",sessionIssuedAt:Math.floor(Date.now()/1000),sessionTokenVersion:2};
  await assert.rejects(bridge.generate(actor),/Sign in with Discord 2FA/);
  const result=await bridge.generate({...actor,discordMfaVerified:true});
  await assert.rejects(bridge.consume("123456789012345679",result.code),/Expired/);
  assert.equal((await bridge.consume(u.discordMfaId,result.code)).data.linked,true);
  await assert.rejects(bridge.consume(u.discordMfaId,result.code),/Expired/);
  await assert.rejects(bridge.power(u.discordMfaId,String(new Types.ObjectId()),{action:"start"}),/not owned/);assert.equal(powerCalls,0);
  assert.equal((await bridge.power(u.discordMfaId,sid,{action:"start"})).data.status,"starting");
  u.tokenVersion++;await assert.rejects(bridge.power(u.discordMfaId,sid,{action:"start"}),/revoked/);
 }finally{if(prev===undefined)delete process.env.PANEL_BRIDGE_TOKEN;else process.env.PANEL_BRIDGE_TOKEN=prev;}
});

test("API request correlation rejects unsafe IDs and emits secret-free JSON metadata",async()=>{
 const {requestCorrelation}=require("../apps/api/dist/common/request-correlation.js");
 const {EventEmitter}=await import("node:events");
 const req={headers:{"x-request-id":"bad\\nrequest"},method:"GET",route:{path:"/auth/me"}};
 const res=new EventEmitter();res.statusCode=200;const headers={};res.setHeader=(key,value)=>{headers[key]=value;};
 let nextCalled=false,logged;
 const original=console.log;console.log=value=>{logged=value;};
 try{
  requestCorrelation()(req,res,()=>{nextCalled=true;});
  assert.equal(nextCalled,true);
  assert.match(headers["X-Request-ID"],/^[0-9a-f-]{36}$/);
  res.emit("finish");
  const record=JSON.parse(logged);
  assert.equal(record.event,"http.request");
  assert.equal(record.requestId,headers["X-Request-ID"]);
  assert.equal(record.route,"/auth/me");
  assert.equal(record.statusCode,200);
  assert.equal(Object.hasOwn(record,"query"),false);
 }finally{console.log=original;}
});
test("Discord bridge resolves unique human-readable server names only within the linked customer's services",async()=>{
 const {DiscordBridge}=require("../apps/api/dist/modules/discord-bridge/discord-bridge.module.js");
 const id=new Types.ObjectId(),actor={id:String(new Types.ObjectId()),role:"customer"};
 let visible=[{_id:id,name:"Survival SMP"}];
 const services={
  listFor:async(user,_filter,permission)=>{assert.equal(user.id,actor.id);assert.equal(permission,"overview");return visible;},
  get:async(serviceId,user,permission)=>{assert.equal(serviceId,String(id));assert.equal(user.id,actor.id);assert.equal(permission,"overview");return visible[0];},
 };
 const bridge=new DiscordBridge({}, {}, services, {}, {}, {}, {}, {}, {}, {}, {});
 assert.equal(await bridge.owned("Survival SMP",actor),String(id));
 await assert.rejects(bridge.owned("Another Customer Server",actor),/Service not found/);
 visible=[{_id:id,name:"Survival SMP"},{_id:new Types.ObjectId(),name:"Survival SMP"}];
 await assert.rejects(bridge.owned("Survival SMP",actor),/More than one/);
});

test("Discord setup rotates session without logging out the confirming browser",async()=>{
 const {AuthController}=require("../apps/api/dist/modules/auth/auth.controller.js");
 const user={_id:new Types.ObjectId(),role:"customer",email:"c@example.org",username:"c",tokenVersion:3,discordMfaId:"123456789012345678"};
 let claims,cookie;
 const controller=new AuthController({createSession:async()=>"session-id"}, {signAsync:async payload=>{claims=payload;return "new-session";}}, {},{log:async()=>{}},{verify:async()=>user},{assertAccess:async()=>{}},{},{});
 const result=await controller.confirmMfa({id:String(user._id),sessionIssuedAt:Math.floor(Date.now()/1000)},{challengeId:"challenge",code:"12345678"},{cookie:(_name,value)=>{cookie=value;}});
 assert.equal(result.token,"new-session");assert.equal(cookie,"new-session");assert.equal(claims.tokenVersion,3);assert.equal(claims.discordMfaVerified,true);
});

test("empty reasoning-only reply retries within a free-only budget and returns visible text",async()=>{
  const assistant=new HostingAssistant({}, {openRouterKey:async()=>"secret-test"});
  const original=global.fetch;let requests=0;
  try{
    global.fetch=async(_url,opts)=>{
      const body=JSON.parse(opts.body);requests++;
      assert.equal(body.model,FREE_MODEL);
      assert.deepEqual(body.provider.max_price,{prompt:0,completion:0});
      assert.ok(body.max_tokens>=1600);
      return requests===1?Response.json({choices:[{finish_reason:"length",message:{content:null,reasoning:"private"}}]}):Response.json({choices:[{message:{content:[{type:"text",text:"Start with a moderate allocation and measure performance."}]}}]});
    };
    const result=await assistant.ask(customer,{message:"I have 20 friends; recommend RAM, storage and CPU for a smooth cheap server."});
    assert.equal(requests,2);assert.match(result.answer,/measure performance/);assert.doesNotMatch(result.answer,/private/);
  }finally{global.fetch=original;}
});

test("hosting catalog presets are unique, OS metadata cannot masquerade as Docker provisioning, release channels distinguish prereleases",()=>{
  const {HOSTING_PRESETS,releaseChannel,parseUbuntuLts}=require("../apps/api/dist/modules/software/hosting-presets.js");
  assert.equal(new Set(HOSTING_PRESETS.map(row=>row.identifier)).size,HOSTING_PRESETS.length);
  assert.ok(HOSTING_PRESETS.length>=35);
  for(const row of HOSTING_PRESETS.filter(row=>row.category==="operating-system"||row.category==="vps-hosting")){
    assert.ok(row.serviceTypes.every(type=>["vps","vds"].includes(type)));
    assert.notEqual(row.installationConfig.method,"docker-image-template");
  }
  assert.equal(releaseChannel("1.2.3-beta.1"),"beta");
  assert.equal(releaseChannel("1.2.3-alpha.1"),"alpha");
  assert.equal(releaseChannel("1.2.3-rc1"),"prerelease");
  assert.equal(releaseChannel("22.1.0-alpine"),"stable");
  assert.equal(releaseChannel("22.1.0",false,true),"lts");
  const os=parseUbuntuLts("Dist: test\nVersion: 20.04 LTS\nSupported: 0\n\nDist: test2\nVersion: 24.04 LTS\nSupported: 1\n");
  assert.equal(os.length,2);assert.equal(os[0].deprecated,true);assert.equal(os[1].deprecated,false);
  assert.deepEqual(parseUbuntuLts("unknown response"),[]);
});

test("OS release page adapters reject arbitrary OS paths and separate deprecated releases",()=>{
 const {parseOsReleasePage}=require("../apps/api/dist/modules/software/hosting-presets.js");
 const alpine='<table><tr><td>v3.20</td><td>2024-05-22</td><td>3.20-stable</td><td><a href="/x">3.20.1</a> 3.20.0</td><td>2026-04-01</td><td>on request</td></tr></table>';
 assert.equal(parseOsReleasePage("alpine",alpine,Date.parse("2026-12-25")).length,2);
 assert.equal(parseOsReleasePage("alpine",alpine,Date.parse("2026-12-25"))[0].deprecated,true);
 const rocky='<a href="9.1/">9.1/</a><a href="9/">9/</a><a href="10.0-beta/">10.0-beta/</a>';
 assert.deepEqual(parseOsReleasePage("rocky",rocky).map(v=>v.version),["9.1"]);
 assert.throws(()=>parseOsReleasePage("http://internal.example",rocky),/Invalid/);
});

test("Docker catalog installer requires synchronized manifest and matching Linux architecture",async()=>{
 const {SoftwareService}=require("../apps/api/dist/modules/software/software.service.js");
 const software={sourceType:"dockerhub-tags",sourceConfig:{repository:"library/nginx"}};
 const service=new SoftwareService(null,null,null,null,null,null,{get:async()=>({architecture:"x86_64"})},null,null);
 const digest="sha256:"+"a".repeat(64);
 const version={version:"1.2.3",metadata:{digest,linuxArchitectures:["amd64"]}};
 assert.equal(await service.verifiedDockerTag(software,version,"node","nginx:1.2.3"),"nginx@"+digest);
 await assert.rejects(service.verifiedDockerTag(software,version,"node","other:1.2.3"),/upstream repository/);
 await assert.rejects(service.verifiedDockerTag(software,{...version,metadata:{digest,linuxArchitectures:["arm64"]}},"node","nginx:1.2.3"),/compatible Linux/);
 await assert.rejects(service.verifiedDockerTag(software,{...version,metadata:{}},"node","nginx:1.2.3"),/manifest digest/);
});

test("intro sources enforce direct HTTPS, MP4/MP3 signatures and 2 GiB limit",()=>{
 const {introVideoLink,validateIntroUpload,introFileSignature,INTRO_MAX_BYTES}=require("../apps/api/dist/modules/portal/intro.service.js");
 assert.equal(INTRO_MAX_BYTES,2147483648);
 assert.equal(introVideoLink("https://example.com/intro.MP4"),"https://example.com/intro.MP4");
 for(const bad of ["http://example.com/a.mp4","https://user:password@example.com/a.mp4","https://example.com/watch","javascript:alert(1)"])assert.throws(()=>introVideoLink(bad));
 validateIntroUpload("video","intro.mp4",INTRO_MAX_BYTES);
 validateIntroUpload("audio","intro.mp3",INTRO_MAX_BYTES);
 assert.throws(()=>validateIntroUpload("video","intro.mp4",INTRO_MAX_BYTES+1));
 assert.throws(()=>validateIntroUpload("video","intro.exe",100));
 assert.throws(()=>validateIntroUpload("audio","intro.mp4",100));
 assert.equal(introFileSignature("video",Buffer.from([0,0,0,24,102,116,121,112,105,115,111,109])),true);
 assert.equal(introFileSignature("audio",Buffer.from("ID3")),true);
 assert.equal(introFileSignature("video",Buffer.from("<html>fake file</html>")),false);
});
test("intro chunk upload is owner/admin only, bounded, offset checked and incomplete assets never publish",async()=>{
 const {IntroService}=require("../apps/api/dist/modules/portal/intro.service.js");
 const {mkdtemp,rm}=await import("node:fs/promises");
 const {tmpdir}=await import("node:os");
 const {join}=await import("node:path");
 const {Readable}=await import("node:stream");
 const dir=await mkdtemp(join(tmpdir(),"nimbus-intro-"));
 let row=null;
 const service=new IntroService({collection:()=>({findOne:async()=>row,updateOne:async(_query,update)=>{row={...row,...update.$set};}})},{log:async()=>{}});
 service.root=dir;
 const request=(bytes,length=bytes.length)=>Object.assign(Readable.from([bytes]),{headers:{"content-type":"application/octet-stream","content-length":String(length)},aborted:false});
 try{
  assert.equal((await service.publicSettings()).videoUrl,"/media/intro-v3.mp4");
  await assert.rejects(service.start("video",{name:"intro.mp4",size:24},customer),/Forbidden/);
  const session=await service.start("video",{name:"intro.mp4",size:24},owner);
  await assert.rejects(service.chunk("video",session.id,"0",request(Buffer.alloc(12)),admin),/not found/i);
  await assert.rejects(service.chunk("video",session.id,"12",request(Buffer.alloc(12)),owner),/offset/);
  await assert.rejects(service.chunk("video",session.id,"0",request(Buffer.alloc(4),12),owner),/Incomplete/);
  assert.equal((await service.chunk("video",session.id,"0",request(Buffer.alloc(12)),owner)).offset,12);
  await assert.rejects(service.finish("video",session.id,owner),/incomplete/i);
  assert.equal((await service.chunk("video",session.id,"12",request(Buffer.alloc(12)),owner)).offset,24);
  await assert.rejects(service.finish("video",session.id,owner),/not valid/);
  await service.cancel("video",session.id,owner);
  assert.equal((await service.publicSettings()).videoUrl,"/media/intro-v3.mp4");
  await assert.rejects(service.update({videoSource:"upload"},owner),/Upload/);
  await service.update({videoSource:"url",videoUrl:"https://example.com/intro.mp4",audioMode:"video"},owner);
  assert.equal((await service.publicSettings()).audioMode,"video");
  assert.equal((await service.publicSettings()).videoUrl,"https://example.com/intro.mp4");
 }finally{await rm(dir,{recursive:true,force:true});}
});

test("bundled MP4 with audio replaces legacy intro selection without deleting uploaded media or links",async()=>{
 const {IntroService}=require("../apps/api/dist/modules/portal/intro.service.js");
 const videoId="12345678-1234-4123-8123-123456789abc";
 let row={_id:"portal-intro",videoSource:"upload",videoId,videoUrl:"https://example.com/old.mp4",audioMode:"video"};
 const before={...row};
 const service=new IntroService({collection:()=>({findOne:async()=>row,updateOne:async(_query,update)=>{row={...row,...update.$set};}})},{log:async()=>{}});
 assert.equal((await service.publicSettings()).custom,false);
 assert.equal((await service.publicSettings()).audioMode,"video");
 assert.equal((await service.settings()).videoId,videoId);
 assert.equal((await service.settings()).videoUrl,before.videoUrl);
 assert.deepEqual(row,before);
 await service.update({videoSource:"upload",audioMode:"video"},owner);
 assert.equal((await service.publicSettings()).custom,true);
 assert.equal((await service.publicSettings()).videoUrl,"/api/v1/portal/intro/media/video/"+videoId);
 await service.update({videoSource:"default",audioMode:"muted"},owner);
 assert.equal((await service.publicSettings()).custom,false);
 assert.equal((await service.settings()).videoId,videoId);
 await service.update({audioMode:"video"},owner);
 assert.equal((await service.publicSettings()).audioMode,"video");
 assert.equal((await service.publicSettings()).videoUrl,"/media/intro-v3.mp4");
});

test("published intro media is served from a hidden directory with ranges, without exposing staged files",async()=>{
 const {IntroService}=require("../apps/api/dist/modules/portal/intro.service.js");
 const express=require("express");
 const {once}=require("node:events");
 const {mkdtemp,mkdir,writeFile,rm}=await import("node:fs/promises");
 const {tmpdir}=await import("node:os");const {join}=await import("node:path");
 const parent=await mkdtemp(join(tmpdir(),"nimbus-media-"));const root=join(parent,".nimbus-intro");
 const id="12345678-1234-4123-8123-123456789abc";
 const bytes=Buffer.from("test published media range bytes");
 await mkdir(root);await writeFile(join(root,"video-"+id+".mp4"),bytes);await writeFile(join(root,"pending-video.mp4"),bytes);
 const svc=new IntroService({collection:()=>({findOne:async()=>({videoId:id})})},{log:async()=>{}});svc.root=root;
 const app=express();app.get("/media/:kind/:id",async(req,res,next)=>{try{await svc.media(req.params.kind,req.params.id,res);}catch(error){res.status(error.getStatus?.()??500).end();}});
 const server=app.listen(0,"127.0.0.1");await once(server,"listening");const base="http://127.0.0.1:"+server.address().port;
 try{
  const response=await fetch(base+"/media/video/"+id);
  assert.equal(response.status,200);assert.match(response.headers.get("content-type"),/^video\/mp4/);assert.deepEqual(Buffer.from(await response.arrayBuffer()),bytes);
  const partial=await fetch(base+"/media/video/"+id,{headers:{range:"bytes=0-3"}});assert.equal(partial.status,206);assert.deepEqual(Buffer.from(await partial.arrayBuffer()),bytes.subarray(0,4));
  assert.equal((await fetch(base+"/media/video/pending-video")).status,404);
  assert.equal((await fetch(base+"/media/video/12345678-1234-4123-8123-123456789abd")).status,404);
 }finally{server.close();await once(server,"close");await rm(parent,{recursive:true,force:true});}
});
