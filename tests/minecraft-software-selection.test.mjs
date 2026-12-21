import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
const require=createRequire(import.meta.url);
require("reflect-metadata");
const { officialMinecraftKind,customerSoftwareAvailable,SoftwareService }=require("../apps/api/dist/modules/software/software.service.js");
const { compatiblePluginVersions,MinecraftPluginsController }=require("../apps/api/dist/modules/console-files/minecraft-plugins.controller.js");
const axios=require("axios");
const software={identifier:"minecraft-paper",category:"minecraft",enabled:true,customerAvailable:false,autoPublish:false,serviceTypes:["minecraft"],installationConfig:{method:"docker-image-template",imageTemplate:"itzg/minecraft-server:java21",versionProbe:"minecraft-log",environment:{TYPE:"PAPER",VERSION:"{version}",EULA:"TRUE"}}};

test("enabled built-in Minecraft choices do not require customer access or publication opt-in",()=>{
 for(const [identifier,kind] of [["vanilla","VANILLA"],["paper","PAPER"],["purpur","PURPUR"],["spigot","SPIGOT"],["folia","FOLIA"],["fabric","FABRIC"],["quilt","QUILT"]]){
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
