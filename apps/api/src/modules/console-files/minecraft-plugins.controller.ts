import { smartPluginSearch } from "../../common/smart-plugin-search";
import { BadRequestException, Body, Controller, Get, Param, Post, Query } from "@nestjs/common";
import { createHash,randomUUID } from "node:crypto";
import axios from "axios";
import { CurrentUser, type AuthUser } from "../../common/auth.decorators";
import { IntegrationsService } from "../integrations/integrations.service";
import { NodesService } from "../nodes/nodes.service";
import { ServicesService } from "../services/services.service";
import { AuditService } from "../audit/audit.service";

const UA = "Nimbus-Panel/1.0 (https://github.com/notdotsxbz/Nimbus-Panel)";
const maxFile = 100 * 1024 * 1024;
export function pluginLoader(software: string) {
  return ({ "minecraft-paper":"paper", "minecraft-purpur":"purpur", "minecraft-folia":"folia", "minecraft-spigot":"spigot", "minecraft-fabric":"fabric", "minecraft-forge":"forge", "minecraft-neoforge":"neoforge", "minecraft-quilt":"quilt" } as Record<string,string>)[software];
}
export function pluginInstallDirectory(loader: string) { return ["fabric","forge","neoforge","quilt"].includes(loader) ? "/mods/" : "/plugins/"; }
export function validatedPluginFile(version: any, projectId: string, game: string, loader: string) {
  if (version?.project_id !== projectId || !version.game_versions?.includes(game) || !version.loaders?.includes(loader))
    throw new BadRequestException("Plugin version is not compatible with this server");
  const file = version.files?.find((f:any)=>f.primary) ?? version.files?.[0];
  if (!file || !/^[a-zA-Z0-9][a-zA-Z0-9_.+()-]{0,199}\.jar$/i.test(file.filename) ||
      !/^[a-f0-9]{128}$/i.test(file.hashes?.sha512 ?? "") || !Number.isInteger(file.size) || file.size <= 0 || file.size > maxFile)
    throw new BadRequestException("No supported verified JAR file");
  let url: URL;
  try { url = new URL(file.url); } catch { throw new BadRequestException("Invalid Modrinth download URL"); }
  if (url.protocol !== "https:" || url.hostname !== "cdn.modrinth.com" || url.port || url.username || url.password)
    throw new BadRequestException("Unexpected Modrinth download source");
  return file as {filename:string;url:string;size:number;hashes:{sha512:string}};
}

/** Prefer the newest stable, verified compatible artifact; fall back to beta/alpha if necessary. */
export function compatiblePluginVersions(rows: unknown, projectId: string, game: string, loader: string): any[] {
  if (!Array.isArray(rows)) return [];
  const priority: Record<string, number> = { release: 0, beta: 1, alpha: 2 };
  return rows.filter(v => {
    if (typeof v?.id !== "string" || !/^[A-Za-z0-9]{1,32}$/.test(v.id) || !Object.hasOwn(priority, v.version_type)) return false;
    try { validatedPluginFile(v, projectId, game, loader); return true; } catch { return false; }
  }).sort((a,b) => priority[a.version_type] - priority[b.version_type] ||
    (Date.parse(b.date_published) || 0) - (Date.parse(a.date_published) || 0) || a.id.localeCompare(b.id));
}


@Controller("services/:id/plugins")
export class MinecraftPluginsController {
  constructor(private readonly services: ServicesService, private readonly nodes: NodesService,
    private readonly integrations: IntegrationsService, private readonly audit: AuditService) {}
  private async context(id:string, actor:AuthUser, mode?:string) {
    const service = await this.services.get(id,actor,"plugins");
    const loader = pluginLoader(service.software ?? "");
    if(service.type !== "minecraft" || !loader || !service.softwareVersion) throw new BadRequestException("Select a supported plugin or mod server in Software first");
    if(mode && mode!==(pluginInstallDirectory(loader)==="/mods/"?"mods":"plugins"))throw new BadRequestException("Selected software does not support this catalog");
    return {service, loader, game:service.softwareVersion};
  }
  private async query(path:string, params?:Record<string,string|number>, timeout=15000,allowNotFound=false) {
    const token = await this.integrations.modrinthToken();
    try {
      return (await axios.get("https://api.modrinth.com/v2"+path,{params,headers:{"User-Agent":UA,...(token?{Authorization:token}:{})},timeout,maxRedirects:0,maxContentLength:5*1024*1024})).data;
    } catch(error) { if(allowNotFound&&axios.isAxiosError(error)&&error.response?.status===404)return null;throw new BadRequestException("Modrinth is unavailable or rate limited; try again shortly"); }
  }
  @Get()
  async search(@Param("id") id:string,@CurrentUser() actor:AuthUser,@Query("q") q="",@Query("offset") offset="0",@Query("mode") mode="") {
    const {loader,game}=await this.context(id,actor,mode);
    const facets=JSON.stringify([pluginInstallDirectory(loader)==="/mods/"?["project_type:mod"]:["project_type:plugin","project_type:mod"],["categories:"+loader],["versions:"+game],["server_side:required","server_side:optional"]]);
    return smartPluginSearch(typeof q==="string"?q:"",20,Math.max(0,Math.min(1000,Math.floor(Number(offset)||0))),(params,fallback)=>this.query("/search",{...params,facets},fallback?4000:10000));
  }
  private async compatibleVersions(project: string, game: string, loader: string) {
    const rows = await this.query("/project/"+project+"/version",{loaders:JSON.stringify([loader]),game_versions:JSON.stringify([game])});
    return compatiblePluginVersions(rows,project,game,loader);
  }
  @Get("installed")
  async installed(@Param("id") id:string,@CurrentUser() actor:AuthUser,@Query("mode") mode=""){
    const {service,loader}=await this.context(id,actor,mode);
    const node=await this.nodes.get(String(service.nodeId));
    const list=await this.nodes.agentCall(node,`/files/${service._id}/list?path=${encodeURIComponent(pluginInstallDirectory(loader))}`,undefined,"GET");
    return (Array.isArray(list?.entries)?list.entries:[]).filter((e:any)=>e.type==="file"&&this.jarName(e.name)&&e.size>0&&e.size<=maxFile).slice(0,200).map((e:any)=>({filename:e.name,size:e.size}));
  }
  private jarName(value:unknown):value is string{return typeof value==="string"&&/^[a-zA-Z0-9][a-zA-Z0-9_.+()-]{0,199}\.jar$/i.test(value);}
  private async jarHash(node:Awaited<ReturnType<NodesService["get"]>>,id:string,path:string){
    const response=await this.nodes.streamServiceFile(node,id,path,AbortSignal.timeout(25000));
    const hash=createHash("sha512");let size=0;
    try{for await(const chunk of response.data){size+=chunk.length;if(size>maxFile)throw new BadRequestException("JAR exceeds supported size");hash.update(chunk);}}finally{response.data.destroy();}
    if(!size)throw new BadRequestException("Empty JAR");
    return hash.digest("hex");
  }
  private async candidate(hash:string,game:string,loader:string){
    const version=await this.query("/version_file/"+hash,{algorithm:"sha512"},15000,true);
    if(!version||typeof version.project_id!=="string"||!/^[A-Za-z0-9]{1,32}$/.test(version.project_id)||!Array.isArray(version.files)||!version.files.some((f:any)=>f.hashes?.sha512?.toLowerCase()===hash))return null;
    const project=await this.query("/project/"+version.project_id);
    if(!(pluginInstallDirectory(loader)==="/mods/"?["mod"]:["plugin","mod"]).includes(project.project_type)||!["required","optional"].includes(project.server_side))return null;
    const installedDate=Date.parse(version.date_published);
    const newest=(await this.compatibleVersions(version.project_id,game,loader)).find(v=>v.id!==version.id&&Date.parse(v.date_published)>installedDate&&v.version_type==="release");
    return {version,newest};
  }
  @Get("installed/check")
  async checkInstalled(@Param("id") id:string,@CurrentUser() actor:AuthUser,@Query("filename") filename:string,@Query("mode") mode=""){
    if(!this.jarName(filename))throw new BadRequestException("Select a supported JAR");
    const {service,loader,game}=await this.context(id,actor,mode);
    const node=await this.nodes.get(String(service.nodeId));
    const hash=await this.jarHash(node,id,pluginInstallDirectory(loader)+filename);
    const result=await this.candidate(hash,game,loader);
    return {filename,hash,recognized:!!result,current:result?.version.version_number??null,latest:result?.newest?{id:result.newest.id,number:result.newest.version_number}:null};
  }
  @Post("installed/update")
  async updateInstalled(@Param("id") id:string,@CurrentUser() actor:AuthUser,@Body() body:{filename?:unknown;hash?:unknown;versionId?:unknown;mode?:string}){
    const filename=body?.filename,hash=body?.hash,versionId=body?.versionId;
    if(!this.jarName(filename)||typeof hash!=="string"||!/^[a-f0-9]{128}$/.test(hash)||typeof versionId!=="string"||!/^[A-Za-z0-9]{1,32}$/.test(versionId))throw new BadRequestException("Check the installed JAR before starting an update");
    const {loader,game}=await this.context(id,actor,body.mode);
    const found=await this.candidate(hash,game,loader);
    if(!found?.newest||found.newest.id!==versionId)throw new BadRequestException("No verified compatible newer release; refresh the check");
    const file=validatedPluginFile(found.newest,found.version.project_id,game,loader);
    let data:Buffer;
    try{data=Buffer.from((await axios.get(file.url,{responseType:"arraybuffer",timeout:120000,maxRedirects:0,maxContentLength:maxFile,headers:{"User-Agent":UA}})).data);}catch{throw new BadRequestException("Plugin download failed");}
    if(data.length!==file.size||createHash("sha512").update(data).digest("hex")!==file.hashes.sha512.toLowerCase())throw new BadRequestException("Plugin checksum mismatch");
    return this.services.withStoppedFileUpdate(id,actor,async(service,node)=>{
      if(pluginLoader(service.software??"")!==loader||service.softwareVersion!==game)throw new BadRequestException("Server software changed");
      const dir=pluginInstallDirectory(loader),old=dir+filename,target=dir+file.filename;
      if(await this.jarHash(node,id,old)!==hash)throw new BadRequestException("Installed JAR changed; run the check again");
      const token=randomUUID();
      const staged=dir+"nimbus-update-"+token+".disabled",backup=dir+"nimbus-backup-"+token+".disabled";
      const rename=async(from:string,to:string)=>{const result=await this.nodes.agentCall(node,`/files/${id}/rename?path=${encodeURIComponent(from)}`,{to},"POST",27000);if(result?.ok!==true)throw new BadRequestException("Node did not confirm file rename");};
      await this.nodes.uploadServiceFile(node,id,staged,data);
      if(await this.jarHash(node,id,staged)!==file.hashes.sha512.toLowerCase())throw new BadRequestException("Staged JAR verification failed");
      try{await rename(old,backup);}catch{throw new BadRequestException("Old JAR rename not confirmed; inspect "+old+" and "+backup+" before starting the server.");}
      try{await rename(staged,target);}catch{
        try{await rename(backup,old);}catch{throw new BadRequestException("Update not confirmed; old JAR retained as "+backup+". Inspect Files before starting.");}
        throw new BadRequestException("Update failed; original JAR restored.");
      }
      await this.audit.log({actorId:actor.id,action:"plugins.update",targetId:id,detail:file.filename});
      return {filename:file.filename,backup,versionNumber:found.newest.version_number,restartRequired:true};
    });
  }

  @Get(":project/versions")
  async versions(@Param("id") id:string,@Param("project") project:string,@CurrentUser() actor:AuthUser,@Query("mode") mode="") {
    const {loader,game}=await this.context(id,actor,mode);
    if(!/^[A-Za-z0-9]{1,32}$/.test(project)) throw new BadRequestException("Invalid project ID");
    const rows=await this.compatibleVersions(project,game,loader);
    return rows.map(v=>({id:v.id,name:v.name,version_number:v.version_number,version_type:v.version_type}));
  }
  @Post("install")
  async install(@Param("id") id:string,@CurrentUser() actor:AuthUser,@Body() body:{projectId:string;versionId?:string;mode?:string}) {
    const {service,loader,game}=await this.context(id,actor,body?.mode);
    if(typeof body?.projectId!=="string"||!/^[A-Za-z0-9]{1,32}$/.test(body.projectId)||(body.versionId!==undefined&&(typeof body.versionId!=="string"||!/^[A-Za-z0-9]{1,32}$/.test(body.versionId)))) throw new BadRequestException("Invalid project/version");
    if(service.status==="suspended"||service.deletionPending||["installing","updating"].includes(service.status)) throw new BadRequestException("Service unavailable for plugin installation");
    const project=await this.query("/project/"+body.projectId);
    if(!(pluginInstallDirectory(loader)==="/mods/"?["mod"]:["plugin","mod"]).includes(project.project_type) || !["required","optional"].includes(project.server_side)) throw new BadRequestException("Not a compatible server project");
    const version=body.versionId ? await this.query("/version/"+body.versionId) : (await this.compatibleVersions(body.projectId,game,loader))[0];
    if(!version) throw new BadRequestException("No compatible "+(pluginInstallDirectory(loader)==="/mods/"?"mod":"plugin")+" release found for Minecraft "+game+" ("+loader+")");
    const file=validatedPluginFile(version,body.projectId,game,loader);
    let data:Buffer;
    try { data=Buffer.from((await axios.get(file.url,{responseType:"arraybuffer",timeout:120000,maxRedirects:0,maxContentLength:maxFile,headers:{"User-Agent":UA}})).data); }
    catch {throw new BadRequestException("Project download failed");}
    if(data.length!==file.size || createHash("sha512").update(data).digest("hex")!==file.hashes.sha512.toLowerCase()) throw new BadRequestException("Project checksum mismatch");
    // The service may have switched software while the artifact was downloading.
    const latest = await this.context(id,actor,body.mode);
    if(latest.game!==game || latest.loader!==loader || latest.service.nodeId.toString()!==service.nodeId.toString() ||
       latest.service.status==="suspended" || latest.service.deletionPending || ["installing","updating"].includes(latest.service.status))
      throw new BadRequestException("Server software or status changed during download; retry installation");
    const node=await this.nodes.get(service.nodeId.toString());
    await this.nodes.uploadServiceFile(node,service._id.toString(),pluginInstallDirectory(loader)+file.filename,data);
    await this.audit.log({actorId:actor.id,action:pluginInstallDirectory(loader)==="/mods/"?"mods.install":"plugins.install",targetId:id,detail:file.filename});
    return {filename:file.filename,versionNumber:version.version_number,gameVersion:game,loader,restartRequired:true};
  }
}


