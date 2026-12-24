import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const require=createRequire(import.meta.url);
require("reflect-metadata");
const { officialMinecraftKind,customerSoftwareAvailable,SoftwareService }=require("../apps/api/dist/modules/software/software.service.js");
const { compatiblePluginVersions,MinecraftPluginsController }=require("../apps/api/dist/modules/console-files/minecraft-plugins.controller.js");
const axios=require("axios");
const software={identifier:"minecraft-paper",category:"minecraft",enabled:true,customerAvailable:false,autoPublish:false,serviceTypes:["minecraft"],installationConfig:{method:"docker-image-template",imageTemplate:"itzg/minecraft-server:java21",versionProbe:"minecraft-log",environment:{TYPE:"PAPER",VERSION:"{version}",EULA:"TRUE"}}};

test("enabled built-in Minecraft choices do not require customer access or publication opt-in",()=>{
 for(const [identifier,kind] of [["vanilla","VANILLA"],["paper","PAPER"],["purpur","PURPUR"],["spigot","SPIGOT"],["folia","FOLIA"],["fabric","FABRIC"],["quilt","QUILT"],["forge","FORGE"],["neoforge","NEOFORGE"]]){
   const preset={...software,identifier:"minecraft-"+identifier,installationConfig:{...software.installationConfig,environment:{TYPE:kind,VERSION:"{version}",EULA:"TRUE"}}};
   assert.equal(officialMinecraftKind(preset),kind);
   assert.equal(customerSoftwareAvailable(preset,"minecraft"),true);
 }
 assert.equal(customerSoftwareAvailable({...software,enabled:false},"minecraft"),false);
 assert.equal(customerSoftwareAvailable(software,"nodejs"),false);
 assert.equal(customerSoftwareAvailable({...software,identifier:"custom"},"minecraft"),false);
 assert.equal(customerSoftwareAvailable({...software,installationConfig:{...software.installationConfig,imageTemplate:"unknown/image"}}, "minecraft"),false);
 assert.equal(customerSoftwareAvailable({...software,installationConfig:{...software.installationConfig,environment:{...software.installationConfig.environment,TYPE:"CUSTOM"}}}, "minecraft"),false);
 assert.equal(customerSoftwareAvailable({...software,installationConfig:{...software.installationConfig,environment:{...software.installationConfig.environment, CUSTOM_SERVER:"/data/other.jar"}}}, "minecraft"),false);
});

test("customer version resolution rejects foreign services and disabled versions before external lookups",async()=>{
 const catalog={findById:async()=>({...software,_id:"507f1f77bcf86cd799439011"})};
 const versions={findOne:async()=>({publicationStatus:"disabled"})};
 const blocked=new SoftwareService(catalog,{},versions,{},{},{get:async()=>{throw Error("forbidden")}}, {},{},{});
 await assert.rejects(blocked.resolveMinecraftVersion("507f1f77bcf86cd799439011","1.21.4",{},"foreign"),/forbidden/);
 const service=new SoftwareService(catalog,{},versions,{},{},{get:async()=>({type:"minecraft"})},{},{},{});
 await assert.rejects(service.resolveMinecraftVersion("507f1f77bcf86cd799439011","1.21.4",{},"owned"),/disabled or incompatible/);
});

const data=Buffer.from("verified artifact");
const file={filename:"plugin.jar",url:"https://cdn.modrinth.com/data/plugin.jar",size:data.length,hashes:{sha512:createHash("sha512").update(data).digest("hex")},primary:true};
const version={id:"stable",project_id:"abcd",game_versions:["1.21.4"],loaders:["paper"],version_type:"release",version_number:"1.2",date_published:"2025-01-01",files:[file]};
const versions=[{...version,id:"newbeta",version_type:"beta",date_published:"2025-04-01"},{...version,id:"oldstable",date_published:"2024-01-01"},version,{...version,id:"wronggame",game_versions:["1.21.5"]},{...version,id:"wrongloader",loaders:["fabric"]},{...version,id:"wrongfile",files:[{...file,url:"https://example.com/plugin.jar"}]}];
test("automatic plugin selection filters exact game, loader, project and verified artifact, then prefers latest stable",()=>{
 assert.deepEqual(compatiblePluginVersions(versions,"abcd","1.21.4","paper").map(v=>v.id),["stable","oldstable","newbeta"]);
 assert.equal(compatiblePluginVersions([versions[0]],"abcd","1.21.4","paper")[0].id,"newbeta");
 assert.deepEqual(compatiblePluginVersions(versions,"different","1.21.4","paper"),[]);
 assert.deepEqual(compatiblePluginVersions(versions,"abcd","1.21.1","paper"),[]);
});
test("install without version ID automatically downloads verified compatible release",async()=>{
 const service={_id:"service",nodeId:"node",type:"minecraft",software:"minecraft-paper",softwareVersion:"1.21.4",status:"online"};
 let uploads=0;
 const controller=new MinecraftPluginsController({get:async()=>service},{get:async()=>({}),uploadServiceFile:async(_node,id,path,bytes)=>{uploads++;assert.equal(id,"service");assert.equal(path,"/plugins/plugin.jar");assert.deepEqual(bytes,data);}}, {},{log:async()=>{}});
 controller.query=async(path)=>path==="/project/abcd"?{project_type:"plugin",server_side:"required"}:path==="/project/abcd/version"?versions:assert.fail("Unexpected query "+path);
 const oldGet=axios.get;
 axios.get=async(url)=>{assert.equal(url,file.url);return {data};};
 try {
  const result=await controller.install("service",{id:"owner"},{projectId:"abcd"});
  assert.equal(result.versionNumber,"1.2");
  assert.equal(result.gameVersion,"1.21.4");
  assert.equal(uploads,1);
  service.softwareVersion="1.19.4";
  await assert.rejects(controller.install("service",{id:"owner"},{projectId:"abcd"}),/No compatible plugin release/);
  assert.equal(uploads,1);
 } finally {axios.get=oldGet;}
});

test("Forge and NeoForge resolve only exact matching loader coordinates",()=>{
 const {loaderGameVersion,selectLoader,loaderVersions}=require("../apps/api/dist/modules/software/minecraft-runtime.js");
 const xml="<metadata><versioning><versions><version>1.21.4-54.0.1</version><version>1.21.4-54.0.10</version><version>1.21.5-55.0.1</version></versions></versioning></metadata>";
 assert.equal(selectLoader("FORGE","1.21.4",loaderVersions(xml)),"54.0.10");
 assert.equal(loaderGameVersion("NEOFORGE","21.4.17"),"1.21.4");
 assert.equal(loaderGameVersion("NEOFORGE","26.1.0.5-beta"),"26.1");
 assert.equal(selectLoader("NEOFORGE","26.1",["26.1.0.5-beta","26.1.0.4","26.1.1.1"]),"26.1.0.4");
 assert.throws(()=>selectLoader("FORGE","1.21.3",loaderVersions(xml)),/No compatible/);
 assert.equal(loaderGameVersion("NEOFORGE","26.1.0.0-alpha.2+snapshot-1"),undefined);
});
test("official version list enforces service access and caches source results", async()=>{
 const catalog={findById:async()=>({...software,_id:"507f1f77bcf86cd799439011"})};
 const svc=new SoftwareService(catalog,{},{},{},{},{get:async()=>({type:"minecraft"})},{},{},{});
 let calls=0;svc.fetchSource=async()=>{calls++;return [{version:"1.21.4"},{version:"1.21.4"},{version:"1.21.10"}]};
 assert.deepEqual((await svc.officialGameVersions("owned","507f1f77bcf86cd799439011",{})).versions,["1.21.10","1.21.4"]);
 await svc.officialGameVersions("owned","507f1f77bcf86cd799439011",{});
 assert.equal(calls,1);
});
test("maintenance persists state, rejects customers and keeps owner/admin recovery access",async()=>{
 const {MaintenanceService}=require("../apps/api/dist/modules/maintenance/maintenance.module.js");
 let row=null;const audit=[];
 const svc=new MaintenanceService({collection:()=>({findOne:async()=>row,updateOne:async(_query,update)=>{row={...update.$set};}})},{log:async e=>audit.push(e)});
 await svc.assertAccess("customer");
 await assert.rejects(svc.set(true,{role:"customer"}),/Administrator required/);
 await svc.set(true,{role:"admin",id:"actor"});
 await assert.rejects(svc.assertAccess("customer"),/temporarily under maintenance/);
 await svc.assertAccess("owner");await svc.assertAccess("admin");
 await svc.set(false,{role:"owner",id:"actor"});await svc.assertAccess("customer");
 assert.equal(audit.length,2);
});


test("optimization reduces only chunk distances and preserves settings",()=>{
 const {optimizeProperties}=require("../apps/api/dist/modules/console-files/minecraft-optimization.js");
 const input="# comment\nview-distance=12\nsimulation-distance=3\nonline-mode=true\n";
 const result=optimizeProperties(input,1048);
 assert.deepEqual(result.changes,{"view-distance":5});
 assert.equal(result.content,"# comment\nview-distance=5\nsimulation-distance=3\nonline-mode=true\n");
 assert.deepEqual(optimizeProperties(result.content,1048).changes,{});
});

test("CAPTCHA verifies server-side action and host and rejects missing tokens",async()=>{
 const {captchaConfig,verifyCaptcha}=require("../apps/api/dist/modules/auth/captcha.js");
 const before=[process.env.TURNSTILE_SITE_KEY,process.env.TURNSTILE_SECRET_KEY];
 try {
  process.env.TURNSTILE_SITE_KEY="site"; process.env.TURNSTILE_SECRET_KEY="secret";
  assert.deepEqual(captchaConfig(),{enabled:true,siteKey:"site"});
  await assert.rejects(verifyCaptcha(undefined,"login"),/Complete/);
  const host=new URL(require("../apps/api/dist/config/env.js").env.webUrl).hostname;
  const valid=async(url,opts)=>{assert.match(url,/siteverify$/);assert.equal(JSON.parse(opts.body).secret,"secret");return {ok:true,json:async()=>({success:true,action:"login",hostname:host})};};
  await verifyCaptcha("token","login",valid);
  await assert.rejects(verifyCaptcha("token","register",valid),/failed or expired/);
  await assert.rejects(verifyCaptcha("token","login",async()=>({ok:true,json:async()=>({success:true,action:"login",hostname:"wrong.example"})})),/failed or expired/);
  delete process.env.TURNSTILE_SECRET_KEY;
  assert.throws(captchaConfig,/incomplete/);
 } finally { for(const [i,key] of ["TURNSTILE_SITE_KEY","TURNSTILE_SECRET_KEY"].entries()) {if(before[i]===undefined)delete process.env[key];else process.env[key]=before[i];} }
});

test("request flood protection rejects overload and releases its active slot once",()=>{
 const {requestProtection}=require("../apps/api/dist/common/request-protection.js");
 const {EventEmitter}=require("node:events");
 const guard=requestProtection(1,2);
 const response=()=>Object.assign(new EventEmitter(),{setHeader(){},status(code){this.code=code;return this;},json(){}});
 const req={ip:"192.0.2.1",socket:{}};
 const a=response(),b=response(),c=response(),d=response();let allowed=0;
 guard(req,a,()=>allowed++);guard(req,b,()=>allowed++);
 assert.equal(b.code,429);a.emit("finish");a.emit("close");
 guard(req,c,()=>allowed++);c.emit("close");guard(req,d,()=>allowed++);
 assert.equal(d.code,429);assert.equal(allowed,2);
});

test("optimization route checks service ownership and confirmed stop before backing up and writing",async()=>{
 const {ConsoleFilesController}=require("../apps/api/dist/modules/console-files/console-files.controller.js");
 const service={_id:"owned",nodeId:"node",type:"minecraft",software:"minecraft-paper",status:"offline",ramMb:1048};
 const calls=[];let running=false;
 const ctl=new ConsoleFilesController({get:async id=>{if(id!=="owned")throw Error("forbidden");return service;}},{get:async()=>({}),agentCall:async(_node,path,body)=>{calls.push({path,body});if(path.endsWith("/metrics"))return {running};if(path.includes("/read?"))return {content:"view-distance=12\nsimulation-distance=10\n"};return {ok:true};}},{log:async()=>{}});
 await assert.rejects(ctl.optimize("foreign",{}),/forbidden/);
 running=true;await assert.rejects(ctl.optimize("owned",{}),/confirm/);assert.equal(calls.length,1);
 running=false;const result=await ctl.optimize("owned",{});assert.equal(result.changes["view-distance"],5);
 assert.match(calls.at(-2).path,/pre-optimize/);assert.equal(calls.at(-2).body.content,"view-distance=12\nsimulation-distance=10\n");assert.match(calls.at(-1).body.content,/view-distance=5/);
});


test("CAPTCHA settings encrypt keys, validate before enabling, and override environment fallback",async()=>{
 const {IntegrationsService}=require("../apps/api/dist/modules/integrations/integrations.service.js");
 const {captchaConfig,verifyCaptcha}=require("../apps/api/dist/modules/auth/captcha.js");
 let row=null, attackEnabled=false;
 const settings={db:{collection:()=>({findOne:async()=>({enabled:attackEnabled})})},findOne:()=>({lean:async()=>row}),updateOne:async(_query,update)=>{row={...update.$set};return {modifiedCount:1};}};
 const service=new IntegrationsService(settings);
 const oldFetch=global.fetch;
 const envKeys=["TURNSTILE_SITE_KEY","TURNSTILE_SECRET_KEY","TURNSTILE_EMERGENCY_DISABLE"];
 const previous=envKeys.map(k=>process.env[k]);
 try {
  process.env.TURNSTILE_SITE_KEY="environment-site"; process.env.TURNSTILE_SECRET_KEY="environment-secret";
  delete process.env.TURNSTILE_EMERGENCY_DISABLE;
  assert.equal((await service.captchaStatus()).source,"environment");
  const dto={enabled:true,siteKey:"new-site",secretKey:"new-secret",testToken:"token"};
  await assert.rejects(service.saveCaptcha({...dto,testToken:undefined},"owner"),/Complete/);
  assert.equal(row,null);
  const host=new URL(require("../apps/api/dist/config/env.js").env.webUrl).hostname;
  global.fetch=async(_url,opts)=>{assert.equal(JSON.parse(opts.body).secret,"new-secret");return {ok:true,json:async()=>({success:true,action:"captcha-settings",hostname:host})};};
  const result=await service.saveCaptcha(dto,"owner");
  assert.equal(result.enabled,true);
  assert.equal(result.siteKey,"new-site");
  assert.equal(result.source,"settings");
  assert.equal(result.secretKey,undefined);
  assert.equal(result.secret,undefined);
  assert.doesNotMatch(JSON.stringify(row),/new-secret/);
  assert.deepEqual(captchaConfig(await service.captchaCredentials()),{enabled:true,siteKey:"new-site"});
  await assert.rejects(verifyCaptcha(undefined,"login",global.fetch,await service.captchaCredentials()),/Complete/);
  attackEnabled=true;
  await assert.rejects(service.saveCaptcha({enabled:false},"owner"),/Disable Under Attack Mode/);
  attackEnabled=false;
  await service.saveCaptcha({enabled:false},"owner");
  assert.equal((await service.captchaCredentials()).enabled,false);
  assert.equal((await service.captchaStatus()).configured,true);
  await service.saveCaptcha({enabled:true,testToken:"token"},"owner");
  process.env.TURNSTILE_EMERGENCY_DISABLE="true";
  assert.equal((await service.captchaCredentials()).enabled,false);
  assert.equal((await service.captchaStatus()).emergencyDisabled,true);
  await assert.rejects(service.saveCaptcha({enabled:true,testToken:"token"},"owner"),/emergency-disable/);
 } finally {
  global.fetch=oldFetch;
  envKeys.forEach((k,i)=>{if(previous[i]===undefined)delete process.env[k];else process.env[k]=previous[i]});
 }
});

test("CAPTCHA integration write route is owner-only",()=>{
 const {IntegrationsController}=require("../apps/api/dist/modules/integrations/integrations.controller.js");
 const {ROLES_KEY}=require("../apps/api/dist/common/auth.decorators.js");
 assert.deepEqual(Reflect.getMetadata(ROLES_KEY,IntegrationsController.prototype.captchaSave),["owner"]);
 assert.deepEqual(Reflect.getMetadata(ROLES_KEY,IntegrationsController),["owner","admin"]);
});



test("catalog installs mods into mods and plugin loaders into plugins",()=>{
 const {pluginLoader,pluginInstallDirectory}=require("../apps/api/dist/modules/console-files/minecraft-plugins.controller.js");
 for(const software of ["fabric","forge","neoforge","quilt"]) {
  assert.equal(pluginLoader("minecraft-"+software),software);
  assert.equal(pluginInstallDirectory(software),"/mods/");
 }
 for(const software of ["paper","purpur","folia","spigot"])assert.equal(pluginInstallDirectory(software),"/plugins/");
});

test("managed allocation DNS never overwrites an unowned existing record",async()=>{
 const {AllocationsService}=require("../apps/api/dist/modules/allocations/allocations.service.js");
 const service=new AllocationsService({}, {}, {});
 const previous=global.fetch;
 let requests=0;
 const id="6b2672a881518bb28f1df9ca";
 const name="node-"+id+".example.com";
 try {
  global.fetch=async()=>{requests++;return {ok:true,json:async()=>({success:true,result:[{name,type:"A",content:"1.2.3.4",comment:"manual"}]})}};
  await assert.rejects(service.ensureNodeDns({domain:"example.com",zoneId:"zone",token:"secret"},id,"2.3.4.5",name),/already in use/);
  assert.equal(requests,1);
  global.fetch=async(url,options)=>{requests++;assert.equal(options.method,"GET");return {ok:true,json:async()=>({success:true,result:[{name,type:"A",content:"2.3.4.5",comment:"nimbus-node:"+id,proxied:false}]})}};
  assert.equal(await service.ensureNodeDns({domain:"example.com",zoneId:"zone",token:"secret"},id,"2.3.4.5",name),name);
  assert.equal(requests,2);
 }finally{global.fetch=previous;}
});


test("DNS migration keeps legacy credentials encrypted and routes old addresses to their original zone",async()=>{
 const {IntegrationsService}=require("../apps/api/dist/modules/integrations/integrations.service.js");
 let row=null, refs={minecraft_aliases:0,allocations:0};
 const model={findOne:()=>({lean:async()=>row}),db:{collection:name=>({countDocuments:async()=>refs[name]})},
  updateOne:async(filter,update)=>{assert.equal(filter.key,"minecraft-dns");row={...update.$set};return {modifiedCount:1};}};
 const service=new IntegrationsService(model);
 service.verifyMinecraftDns=async dto=>({domain:dto.domain,zoneId:dto.zoneId,token:dto.apiToken});
 const old={domain:"play.example.com",zoneId:"old",apiToken:"old-secret"};
 const fresh={domain:"mc.example.net",zoneId:"new",apiToken:"new-secret"};
 await service.saveMinecraftDns(old,"owner");
 refs.minecraft_aliases=1;refs.allocations=50;
 await assert.rejects(service.saveMinecraftDns(fresh,"owner"),/Confirm the migration/);
 const saved=await service.saveMinecraftDns({...fresh,preserveExisting:true},"owner");
 assert.equal(saved.domain,fresh.domain);
 assert.deepEqual(saved.legacy,[{domain:old.domain,zoneId:old.zoneId}]);
 assert.doesNotMatch(JSON.stringify(saved),/secret/);
 assert.doesNotMatch(JSON.stringify(row),/secret/);
 assert.equal((await service.minecraftDnsCredentialsFor("oakmc.play.example.com","old")).token,"old-secret");
 assert.equal((await service.minecraftDnsCredentialsFor("node-id.mc.example.net")).token,"new-secret");
 assert.equal(await service.minecraftDnsCredentialsFor("other.play.example.com","new"),null);
 assert.equal(await service.minecraftDnsCredentialsFor("different.oakmc.play.example.com"),null);
 await assert.rejects(service.resetMinecraftDns("owner"),/Remove custom addresses/);
 await assert.rejects(service.saveMinecraftDns({...old,zoneId:"different",preserveExisting:true},"owner"),/previous zone/);
 await service.rotateLegacyMinecraftDns({...old,apiToken:"rotated"},"owner");
 assert.equal((await service.minecraftDnsCredentialsFor("oakmc.play.example.com","old")).token,"rotated");
 assert.equal((await service.minecraftDnsCredentials()).domain,fresh.domain);
 refs.minecraft_aliases=refs.allocations=0;
 assert.equal((await service.resetMinecraftDns("owner")).configured,false);
 assert.equal(await service.minecraftDnsCredentials(),null);
 assert.equal((await service.minecraftDnsCredentialsFor("oakmc.play.example.com","old")).token,"rotated");
});

test("DNS validation tests real write permissions and deletes only the owned temporary record",async()=>{
 const {IntegrationsService}=require("../apps/api/dist/modules/integrations/integrations.service.js");
 const service=new IntegrationsService({});
 const zoneId="a".repeat(32), dto={domain:"play.example.com",zoneId,apiToken:"secret"};
 let probe=null,deleted=[],failWrite=false;
 const previous=global.fetch;
 const reply=result=>({ok:true,json:async()=>({success:true,result})});
 try{
  global.fetch=async(url,opts)=>{
   if(!url.includes("/dns_records"))return reply({id:zoneId,name:"example.com"});
   if(opts.method==="POST"){
    if(failWrite)return {ok:false,json:async()=>({success:false})};
    probe={id:"owned",...JSON.parse(opts.body)};
    assert.equal(probe.type,"TXT");
    return reply(probe);
   }
   if(opts.method==="DELETE"){deleted.push(url.split("/").at(-1));probe=null;return reply({id:"owned"});}
   return reply(probe?[probe,{id:"unrelated",name:probe.name,type:"TXT",comment:"other"}]:[]);
  };
  assert.deepEqual(await service.validateMinecraftDns(dto),{valid:true,domain:dto.domain,zoneId});
  assert.deepEqual(deleted,["owned"]);
  failWrite=true;
  await assert.rejects(service.validateMinecraftDns(dto),/Cloudflare rejected/);
  assert.deepEqual(deleted,["owned"]);
 }finally{global.fetch=previous;}
});

test("DNS changes, validation, previous token rotation and reset are owner-only",()=>{
 const {IntegrationsController}=require("../apps/api/dist/modules/integrations/integrations.controller.js");
 const {ROLES_KEY}=require("../apps/api/dist/common/auth.decorators.js");
 for(const key of ["saveMinecraftDns","validateMinecraftDns","rotateLegacyMinecraftDns","resetMinecraftDns"])
  assert.deepEqual(Reflect.getMetadata(ROLES_KEY,IntegrationsController.prototype[key]),["owner"]);
});

test("DNS reconciliation keeps both previous and current managed pool hostnames updated",async()=>{
 const {AllocationsService}=require("../apps/api/dist/modules/allocations/allocations.service.js");
 const nodeId="6b2672a881518bb28f1df9ca";
 const hostnames=["node-"+nodeId+".old.example.com","n-0123456789.new.example.com","play.new.example.com"];
 const calls=[];
 const allocations={distinct:async key=>key==="nodeId"?[nodeId]:hostnames,
  db:{collection:()=>({distinct:async()=>[],findOne:async()=>({ip:"1.2.3.4",lastHeartbeat:{publicIpv4:"1.2.3.4",publicIpSource:"aws-imdsv2"}})})},
  updateMany:async(filter,update)=>calls.push([filter.hostname,update.$set.ip])};
 const integrations={minecraftDnsCredentialsFor:async name=>({domain:name.slice(name.indexOf(".")+1),zoneId:name,token:"secret"})};
 const service=new AllocationsService(allocations,{},integrations);
 service.ensureNodeDns=async(config,id,ip,hostname)=>{assert.equal(id,nodeId);assert.equal(ip,"1.2.3.4");assert.ok(hostnames.includes(hostname));return hostname;};
 await service.syncManagedDns();
 assert.deepEqual(calls,hostnames.map(h=>[h,"1.2.3.4"]));
});

test("optimization scales workload conservatively with CPU, RAM and concurrent players",()=>{
 const {optimizeProperties}=require("../apps/api/dist/modules/console-files/minecraft-optimization.js");
 const original="view-distance=12\nsimulation-distance=10\nmax-players=40\nonline-mode=true\n";
 const light=optimizeProperties(original,4096,200,2);
 const busy=optimizeProperties(original,4096,200,40);
 const cpuLimited=optimizeProperties(original,4096,25,40);
 assert.ok(busy.changes["view-distance"]<light.changes["view-distance"]);
 assert.ok(cpuLimited.changes["view-distance"]<=busy.changes["view-distance"]);
 assert.ok(cpuLimited.changes["simulation-distance"]>=3);
 assert.match(busy.content,/max-players=40\nonline-mode=true/);
 assert.deepEqual(optimizeProperties(busy.content,4096,200,40).changes,{});
});

test("Assign Service exposes real VPS provider routes without enabling Docker VPS provisioning",()=>{
 const source=readFileSync(new URL("../apps/web/src/app/admin/services/page.tsx",import.meta.url),"utf8");
 assert.match(source,/<option value="vps">VPS/);
 assert.match(source,/virtual-machines\/provider\/templates/);
 assert.match(source,/provider\.templates\.includes\(t\.vmid\)/);
 assert.match(source,/api\.post\("\/virtual-machines\/" \+ vmMode/);
 assert.match(source,/Choose an OS \(e\.g\. Ubuntu\)/);
});

test("optimization validates player targets and passes the plan limits to the workload heuristic",async()=>{
 const {ConsoleFilesController}=require("../apps/api/dist/modules/console-files/console-files.controller.js");
 const service={_id:"owned",nodeId:"node",type:"minecraft",software:"minecraft-paper",status:"offline",ramMb:4096,cpuPercent:25};
 const calls=[];
 const ctl=new ConsoleFilesController({get:async()=>service},{get:async()=>({}),agentCall:async(_node,path,body)=>{calls.push({path,body});if(path.endsWith("/metrics"))return {running:false};if(path.includes("/read?"))return {content:"view-distance=12\nsimulation-distance=10\nmax-players=40\n"};return {ok:true};}},{log:async()=>{}});
 await assert.rejects(ctl.optimize("owned",{}, {expectedPlayers:-1}),/player count/);
 assert.equal(calls.filter(c=>c.path.includes("/write?")).length,0);
 const result=await ctl.optimize("owned",{}, {expectedPlayers:40});
 assert.equal(result.expectedPlayers,40);
 assert.deepEqual(result.changes,{"view-distance":3,"simulation-distance":3});
});


test("opted-in EC2 node sync works even before a pool exists; only private command route and IMDS permit a change",async()=>{
 const {AllocationsService}=require("../apps/api/dist/modules/allocations/allocations.service.js");
 const id="6b2672a881518bb28f1df9ca",at=new Date(),changes=[];
 const node={ip:"1.2.3.4",agentUrl:"https://10.0.1.2:7443",autoPublicIpSync:true,lastHeartbeatAt:at,lastHeartbeat:{publicIpv4:"2.3.4.5",publicIpSource:"aws-imdsv2"}};
 const collection={distinct:async()=>[id],findOne:async()=>({...node}),updateOne:async(filter,update)=>{changes.push([filter,update]);return {modifiedCount:1}}};
 const svc=new AllocationsService({distinct:async()=>[],db:{collection:()=>collection}},{},{});
 await svc.syncManagedDns();
 assert.equal(changes.length,1);assert.equal(changes[0][0].agentUrl,node.agentUrl);
 assert.equal(changes[0][0].lastHeartbeatAt,at);assert.deepEqual(changes[0][1],{$set:{ip:"2.3.4.5"}});
 for(const modify of [()=>{node.autoPublicIpSync=false;},()=>{node.autoPublicIpSync=true;node.lastHeartbeat.publicIpSource="https-egress";},()=>{node.lastHeartbeat.publicIpSource="aws-imdsv2";node.agentUrl="https://1.2.3.4:7443";}]){
  modify();await svc.syncManagedDns();assert.equal(changes.length,1);
 }
});

test("new managed node labels are short and stable, while existing names remain reconcilable",async()=>{
 const {AllocationsService}=require("../apps/api/dist/modules/allocations/allocations.service.js");
 const service=new AllocationsService({}, {}, {});
 const id="6b2672a881518bb28f1df9ca",config={domain:"example.com",zoneId:"zone",token:"secret"};
 const name=service.shortNodeHostname(id,config.domain);
 assert.match(name,/^n-[a-f0-9]{10}\.example\.com$/);
 assert.equal(service.shortNodeHostname(id,config.domain),name);
 assert.notEqual(service.shortNodeHostname("6b2672a881518bb28f1df9cb",config.domain),name);
 const old=global.fetch; const calls=[];
 try{
  global.fetch=async(url,opts)=>{calls.push([url,opts.method]);return {ok:true,json:async()=>({success:true,result:opts.method==="GET"?[]:JSON.parse(opts.body)})}};
  assert.equal(await service.ensureNodeDns(config,id,"1.2.3.4"),name);
  assert.equal(await service.ensureNodeDns(config,id,"1.2.3.4","play.example.com"),"play.example.com");
  assert.equal(calls.filter(c=>c[1]==="POST").length,2);
 }finally{global.fetch=old;}
});

test("manual managed allocation verifies node and DNS before saving; unmanaged stays opt-out",async()=>{
 const {AllocationsService}=require("../apps/api/dist/modules/allocations/allocations.service.js");
 const id="6b2672a881518bb28f1df9ca",ip="1.2.3.4";
 const node={_id:id,ip,online:true,lastHeartbeatAt:new Date(),lastHeartbeat:{publicIpv4:ip,publicIpSource:"aws-imdsv2"}};
 const saved=[],calls=[];
 const model={db:{collection:()=>({findOne:async()=>node})},createIndexes:async()=>{},findOne:async()=>null,exists:async()=>false,
  create:async row=>{saved.push(row);return {_id:id,...row};}};
 const svc=new AllocationsService(model,{log:async()=>{}},{minecraftDnsCredentialsFor:async h=>h.endsWith(".example.com")?{domain:"example.com",zoneId:"zone",token:"secret"}:null});
 svc.ensureNodeDns=async(config,nodeId,address,hostname)=>{calls.push(hostname);assert.equal(nodeId,id);assert.equal(address,ip);return hostname;};
 await assert.rejects(svc.allocate(id,"1.2.3.5",4001,"tcp","admin","play.example.com",true),/direct public IPv4/);
 await assert.rejects(svc.allocate(id,ip,4001,"tcp","admin","play.other.com",true),/configured Minecraft DNS/);
 assert.equal(saved.length,0);
 await svc.allocate(id,ip,4001,"tcp","admin","play.example.com",true);
 assert.equal(saved[0].managedDns,true);assert.deepEqual(calls,["play.example.com"]);
 await svc.allocate(id,ip,4002,"tcp","admin","external.other.com",false);
 assert.equal(saved[1].managedDns,undefined);
 assert.equal(calls.length,1);
 svc.ensureNodeDns=async()=>{throw Error("Cloudflare rejected");};
 await assert.rejects(svc.allocate(id,ip,4003,"tcp","admin","failed.example.com",true),/Cloudflare rejected/);
 assert.equal(saved.length,2);
});
