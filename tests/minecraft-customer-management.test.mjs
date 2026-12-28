import {test} from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
require("reflect-metadata");
const {validatedPluginFile,pluginLoader,MinecraftPluginsController}=require("../apps/api/dist/modules/console-files/minecraft-plugins.controller.js");
const {BackupsService}=require("../apps/api/dist/modules/backups/backups.service.js");
const {ConsoleFilesController}=require("../apps/api/dist/modules/console-files/console-files.controller.js");
const version={project_id:"abcd",game_versions:["1.21.4"],loaders:["paper"],files:[{filename:"test.jar",url:"https://cdn.modrinth.com/data/abcd/test.jar",size:10,hashes:{sha512:"a".repeat(128)},primary:true}]};
test("Modrinth checks project, game, loader, CDN, size and digest",()=>{
 assert.equal(pluginLoader("minecraft-paper"),"paper");
 assert.equal(pluginLoader("minecraft-vanilla"),undefined);
 assert.equal(validatedPluginFile(version,"abcd","1.21.4","paper").filename,"test.jar");
 for(const args of [["wrong","1.21.4","paper"],["abcd","1.8","paper"],["abcd","1.21.4","fabric"]])assert.throws(()=>validatedPluginFile(version,...args));
 for(const patch of [{url:"https://127.0.0.1/a.jar"},{filename:"../bad.jar"},{size:104857601},{hashes:{sha512:"bad"}}])assert.throws(()=>validatedPluginFile({...version,files:[{...version.files[0],...patch}]},"abcd","1.21.4","paper"));
});
test("plugin and upload operations enforce service ownership before contacting the node",async()=>{
 const denied={get:async()=>{throw Error("denied")}};
 const nodes={get:()=>assert.fail("node contacted before ownership check")};
 const plugins=new MinecraftPluginsController(denied,nodes,{},{});
 await assert.rejects(plugins.install("id",{id:"other"},{projectId:"abcd",versionId:"abcd"}),/denied/);
 const files=new ConsoleFilesController(denied,nodes,{});
 await assert.rejects(files.upload("id",{id:"other"},"/foo.jar",{}),/denied/);
});
test("download checks backup service ownership before streaming",async()=>{
 const backups={findById:async()=>({serviceId:"owned",status:"completed",destination:"local"})};
 const nodes={get:()=>assert.fail("node accessed")};
 const service=new BackupsService(backups,nodes,{get:async()=>{throw Error("denied")}},{},{});
 await assert.rejects(service.download("6b28fee8670d33e45ff9aec4",{id:"other",role:"customer"}),/denied/);
});

test("Minecraft console surfaces node command failures instead of reporting success",async()=>{
 const controller=new ConsoleFilesController({get:async()=>({_id:"service",nodeId:"node",type:"minecraft"})},{get:async()=>({}),agentCall:async()=>({error:true,lines:["RCON unavailable"]})},{log:async()=>assert.fail("failed command marked successful")});
 await assert.rejects(controller.exec("service",{id:"owner"},{command:"list"}),/RCON unavailable/);
 await assert.rejects(controller.exec("service",{id:"owner"},{command:"list\nstop"}),/Command must be/);
});

const {BackupDownloadTickets}=require("../apps/api/dist/modules/backups/download-tickets.js");
const {BackupsController}=require("../apps/api/dist/modules/backups/backups.controller.js");
const actor={id:"owner",role:"customer",email:"",username:"owner",sessionTokenVersion:2};
test("download tickets are single-use, backup-scoped, and expiring",()=>{
 const tickets=new BackupDownloadTickets();
 const ticket=tickets.issue("one",actor,100);
 assert.throws(()=>tickets.consume("two",ticket,101),/Invalid or expired/);
 assert.deepEqual(tickets.consume("one",ticket,102),actor);
 assert.throws(()=>tickets.consume("one",ticket,103),/Invalid or expired/);
 const expired=tickets.issue("one",actor,100);
 assert.throws(()=>tickets.consume("one",expired,60100),/Invalid or expired/);
});
test("ticket issuance requires backup ownership and redemption rechecks session revocation",async()=>{
 const res={setHeader(){}};
 const denied=new BackupsController({downloadableService:async()=>{throw Error("denied")}},{},{});
 await assert.rejects(denied.issueDownloadTicket("id",actor,res),/denied/);
 const c=new BackupsController({downloadableService:async()=>({}),download:async()=>assert.fail("revoked session downloaded")},{},{getTokenVersion:async()=>3});
 const {ticket}=await c.issueDownloadTicket("id",actor,res);
 await assert.rejects(c.redeemDownloadTicket("id",{ticket},res),/Session revoked/);
 await assert.rejects(c.redeemDownloadTicket("id",{ticket},res),/Invalid or expired/);
});

test("player list and SNBT data reflect actual game state without fabricating missing fields",()=>{
 const {parsePlayerList,parsePlayerData,playerName}=require("../apps/api/dist/modules/console-files/minecraft-players.js");
 assert.deepEqual(parsePlayerList("There are 2 of a max of 20 players online: Alex, Steve"),{online:2,max:20,players:["Alex","Steve"]});
 assert.throws(()=>parsePlayerList("Server unavailable"));
 assert.equal(playerName.test("@a"),false);
 const row=value=>"Alex has the following entity data: "+value;
 const result=parsePlayerData({Health:row("18.5f"),foodLevel:row("14"),Dimension:row('"minecraft:the_nether"'),Pos:row("[1.0d, 64.0d, -3.25d]"),playerGameType:row("1"),Inventory:row('[{Slot: 0b, id: "minecraft:stone", count: 3, components: {"foo": [1, 2]}}]')});
 assert.equal(result.health,18.5);
 assert.equal(result.hunger,14);
 assert.equal(result.gameMode,"Creative");
 assert.deepEqual(result.position,[1,64,-3.25]);
 assert.deepEqual(result.inventory,[{slot:0,id:"minecraft:stone",count:3}]);
 assert.equal(parsePlayerData({}).health,null);
 assert.equal(parsePlayerData({}).inventory,null);
});

test("delegated access is operation scoped and revoked or expired grants fail closed",async()=>{
 const {ServicesService}=require("../apps/api/dist/modules/services/services.service.js");
 const {Types}=require("mongoose");
 const ownerId=new Types.ObjectId(),delegate=new Types.ObjectId();
 const service={ownerId,type:"minecraft",subscriptionStatus:"active",delegates:[{userId:delegate,permissions:["overview","logs"]}]};
 const svc=new ServicesService({findById:async()=>service},{},{},{},{});
 const user={id:String(delegate),role:"customer"};
 assert.equal(await svc.get("id",user,"logs"),service);
 await assert.rejects(svc.get("id",user,"console"),/permission/);
 await assert.rejects(svc.get("id",user),/permission/);
 service.expiresAt=new Date(0);
 await assert.rejects(svc.get("id",user,"logs"),/permission/);
 delete service.expiresAt;service.delegates=[];
 await assert.rejects(svc.get("id",user,"logs"),/permission/);
 assert.equal(await svc.get("id",{id:String(ownerId),role:"customer"}),service);
});

test("only service owner can grant validated permissions, using an atomic capped update",async()=>{
 const {ServicesService}=require("../apps/api/dist/modules/services/services.service.js");
 const {Types}=require("mongoose");
 const ownerId=new Types.ObjectId(),delegate=new Types.ObjectId(),id=new Types.ObjectId();
 const row={_id:id,ownerId,type:"minecraft",subscriptionStatus:"active",delegates:[]};
 let writes=0;
 const model={findById:async()=>row,db:{collection:()=>({findOneAndUpdate:async(filter,pipeline,options)=>{
  writes++;assert.equal(String(filter.ownerId),String(ownerId));assert.equal(filter.$expr.$lt[1],20);assert.equal(options.returnDocument,"after");
  row.delegates=pipeline[0].$set.delegates.$concatArrays[1].$literal;return row;
 }})}};
 const users={findOne:async()=>({_id:delegate}),find:()=>({select:()=>({lean:async()=>[{_id:delegate,email:"delegate@example.com"}]})})};
 const svc=new ServicesService(model,users,{},{log:async()=>{}},{});
 const owner={id:String(ownerId),role:"customer"};
 await assert.rejects(svc.grantAccess(String(id),owner,"delegate@example.com",["admin"]),/Invalid/);
 await assert.rejects(svc.grantAccess(String(id),{id:String(delegate),role:"customer"},"delegate@example.com",["logs"]),/permission/);
 assert.equal(writes,0);
 const result=await svc.grantAccess(String(id),owner,"delegate@example.com",["logs"]);
 assert.deepEqual(result[0].permissions,["overview","logs"]);assert.equal(writes,1);
});

test("player controls only accept exact names and allowlisted game actions; inventory includes ender chest",()=>{
 const {parsePlayerData,playerActionCommand,playerRoster}=require("../apps/api/dist/modules/console-files/minecraft-players.js");
 assert.equal(playerActionCommand("Alex","op"),"op Alex");
 assert.equal(playerActionCommand("@a","op"),null);
 assert.equal(playerActionCommand("Alex\nstop","heal"),null);
 assert.equal(playerActionCommand("Alex\n","heal"),null);
 assert.equal(playerActionCommand("Alex","constructor"),null);
 assert.deepEqual(playerRoster('[{"name":"Alex","ip":"secret"}]'),["Alex"]);
 assert.equal(playerRoster("broken"),null);
 const data=parsePlayerData({EnderItems:'Alex has the following entity data: [{Slot: 3b, id: "minecraft:stone", count: 2}]'});
 assert.deepEqual(data.enderChest,[{slot:3,id:"minecraft:stone",count:2}]);
 assert.equal(data.inventory,null);
});
test("delegated player inspection does not grant command access",async()=>{
 let agentCalls=0;
 const controller=new ConsoleFilesController({get:async(id,user,permission)=>{if(permission==="console")throw Error("denied");return {_id:"service",nodeId:"node",type:"minecraft"};}},{get:async()=>({}),agentCall:async()=>{agentCalls++;}},{});
 await assert.rejects(controller.playerAction("service","Alex",{id:"viewer"},{action:"op"}),/denied/);
 assert.equal(agentCalls,0);
});
test("mod catalog rejects plugin-mode queries on mod loaders",async()=>{
 const {pluginInstallDirectory}=require("../apps/api/dist/modules/console-files/minecraft-plugins.controller.js");
 assert.equal(pluginInstallDirectory("fabric"),"/mods/");
 const controller=new MinecraftPluginsController({get:async()=>({type:"minecraft",software:"minecraft-fabric",softwareVersion:"1.21.4"})},{},{modrinthToken:()=>assert.fail("wrong catalog requested")},{});
 await assert.rejects(controller.search("id",actor,"","0","plugins"),/does not support/);
});

test("dashboard counts unique customers with owned current services or ready VMs, not every registered user",async()=>{
 const {ServicesService}=require("../apps/api/dist/modules/services/services.service.js");
 const services={countDocuments:async()=>0,find:()=>({select:async()=>[]}),aggregate:async()=>[]};
 const users={aggregate:async pipeline=>{
  assert.deepEqual(pipeline[0].$match,{role:"customer",deletedAt:null});
  assert.equal(pipeline[1].$lookup.from,"services");
  assert.equal(pipeline[1].$lookup.localField,"_id");
  assert.equal(pipeline[1].$lookup.pipeline[0].$match.deletionPending.$ne,true);
  assert.equal(pipeline[1].$lookup.pipeline[0].$match.subscriptionStatus.$ne,"expired");
  assert.equal(pipeline[2].$lookup.from,"virtual_machines");
  assert.deepEqual(pipeline.at(-1),{$count:"count"});
  return [{count:3}];
 }};
 const svc=new ServicesService(services,users,{},{},{});
 svc.runtimeViews=async()=>[];
 assert.equal((await svc.stats()).customerCount,3);
});

test("Discord plugin list preserves structured files",async()=>{
 const {DiscordBridge}=require("../apps/api/dist/modules/discord-bridge/discord-bridge.module.js");
 const bridge=Object.create(DiscordBridge.prototype);
 bridge.actor=async()=>({actor}); bridge.owned=async()=> "service";
 bridge.services={get:async()=>({type:"minecraft",software:"minecraft-paper",softwareVersion:"1.21.4",name:"testing"})};
 bridge.serviceNode=async()=>({});
 bridge.nodes={agentCall:async()=>({entries:[{name:"Test.jar",type:"file",size:20}]})};
 const {data}=await bridge.plugins("discord","testing",{action:"list"});
 assert.equal(data.files.entries[0].name,"Test.jar");
 assert.equal(data.files.total,1);
});
test("Discord install resolves slug to canonical ID and rejects corrupt artifacts",async()=>{
 const {DiscordBridge}=require("../apps/api/dist/modules/discord-bridge/discord-bridge.module.js");
 const {createHash}=require("node:crypto");
 const axios=require("axios").default;
 const original=axios.get;
 const bytes=Buffer.from("jar fixture");
 const hash=createHash("sha512").update(bytes).digest("hex");
 const service={type:"minecraft",software:"minecraft-paper",softwareVersion:"1.21.4",name:"testing",status:"active",nodeId:"node"};
 const bridge=Object.create(DiscordBridge.prototype);
 bridge.actor=async()=>({actor}); bridge.owned=async()=> "service"; bridge.limit=()=>{};
 bridge.services={get:async()=>service};bridge.serviceNode=async()=>({});
 bridge.integrations={modrinthToken:async()=>null};
 bridge.audit={log:async()=>{}};
 let uploads=0, corrupt=false;
 bridge.nodes={uploadServiceFile:async(node,id,path,data)=>{uploads++;assert.equal(path,"/plugins/Test.jar");assert.deepEqual(data,bytes);return {ok:true};}};
 axios.get=async(url,options)=>{
  if(url.endsWith("/project/test-plugin")) return {data:{id:"abcd",project_type:"plugin",server_side:"required"}};
  if(url.endsWith("/project/abcd/version")) return {data:[{id:"vers1",project_id:"abcd",version_type:"release",version_number:"1.0",game_versions:["1.21.4"],loaders:["paper"],files:[{filename:"Test.jar",url:"https://cdn.modrinth.com/data/abcd/Test.jar",size:bytes.length,hashes:{sha512:hash},primary:true}]}]};
  assert.equal(url,"https://cdn.modrinth.com/data/abcd/Test.jar");assert.equal(options.maxRedirects,0);assert.equal(options.maxContentLength,bytes.length);
  return {data:corrupt?Buffer.from("bad"):bytes};
 };
 try{
  const result=await bridge.plugins("discord","testing",{action:"install",plugin:"test-plugin",versionId:null});
  assert.equal(result.data.restartRequired,true);assert.equal(uploads,1);
  corrupt=true;
  await assert.rejects(bridge.plugins("discord","testing",{action:"install",plugin:"test-plugin"}),e=>e.getResponse().code==="plugin_download_failed");
  assert.equal(uploads,1);
 }finally{axios.get=original;}
});

test("Discord MFA template is valid PNG and changes with the code",()=>{
 const {renderDiscordOtpCard}=require("../apps/api/dist/modules/auth/discord-otp-card.js");
 const a=renderDiscordOtpCard("12345678"), b=renderDiscordOtpCard("87654321");
 assert.deepEqual([...a.subarray(0,8)],[137,80,78,71,13,10,26,10]);
 assert.equal(a.readUInt32BE(16),720);assert.equal(a.readUInt32BE(20),1035);
 assert.notDeepEqual(a,b);assert.throws(()=>renderDiscordOtpCard("bad"));
});
test("Discord bridge distinguishes expired verification without weakening the fresh check",async()=>{
 const {DiscordBridge}=require("../apps/api/dist/modules/discord-bridge/discord-bridge.module.js");
 const bridge=Object.create(DiscordBridge.prototype);
 bridge.links={findOne:async()=>({userId:"test",tokenVersion:1,verifiedAt:new Date(Date.now()-11*60000)})};
 bridge.user=async()=>({discordMfaId:"discord",tokenVersion:1,_id:"test",email:"test@example.test",username:"test"});
 await assert.rejects(bridge.actor("discord",true),e=>e.getResponse().code==="discord_reverification_required");
 assert.equal((await bridge.actor("discord",false)).actor.id,"test");
});

test("panel and Discord plugin search recover typos without Elasticsearch and retain compatibility facets",async()=>{
 const {DiscordBridge}=require("../apps/api/dist/modules/discord-bridge/discord-bridge.module.js");
 const previousUrl=process.env.ELASTICSEARCH_URL; delete process.env.ELASTICSEARCH_URL;
 const service={type:"minecraft",software:"minecraft-paper",softwareVersion:"1.21.4",name:"testing",status:"active",nodeId:"node"};
 const response={hits:[{project_id:"via",title:"ViaVersion",slug:"viaversion"},{project_id:"other",title:"Other"}],total_hits:2};
 const controller=new MinecraftPluginsController({get:async()=>service},{},{},{});
 let firstFacets;
 controller.query=async(path,params)=>{
   assert.equal(path,"/search");
   assert.ok(JSON.parse(params.facets).some(f=>f.includes("versions:1.21.4")));
   if(params.query){firstFacets=params.facets;return {hits:[],total_hits:0};}
   assert.equal(params.facets,firstFacets);assert.equal(params.limit,100);return response;
 };
 const bridge=Object.create(DiscordBridge.prototype);
 bridge.actor=async()=>({actor});bridge.owned=async()=> "service";bridge.services={get:async()=>service};
 bridge.serviceNode=async()=>({});bridge.integrations={modrinthToken:async()=>null};
 const original=globalThis.fetch;
 let discordFacets;
 globalThis.fetch=async(url)=>{
   const params=new URL(url).searchParams;
   if(params.get("query")){discordFacets=params.get("facets");return Response.json({hits:[],total_hits:0});}
   assert.equal(params.get("facets"),discordFacets);assert.equal(params.get("limit"),"100");
   return Response.json(response);
 };
 try{
   const panel=await controller.search("service",actor,"viaverison","0","plugins");
   assert.deepEqual(panel.hits.map(h=>h.project_id),["via"]);assert.equal(panel.total,1);
   const discord=await bridge.plugins("discord","testing",{action:"search",query:"viaverison"});
   assert.deepEqual(discord.data.hits.map(h=>h.projectId),["via"]);assert.equal(discord.data.total,1);
 }finally{
   globalThis.fetch=original;
   if(previousUrl===undefined)delete process.env.ELASTICSEARCH_URL;else process.env.ELASTICSEARCH_URL=previousUrl;
 }
});
