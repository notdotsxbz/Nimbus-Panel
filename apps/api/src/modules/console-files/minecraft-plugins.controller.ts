import { BadRequestException, Body, Controller, Get, Param, Post, Query } from "@nestjs/common";
import { createHash } from "node:crypto";
import axios from "axios";
import { elasticEnabled, rankPluginHits } from "../../common/elastic-search";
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
  private async query(path:string, params?:Record<string,string|number>) {
    const token = await this.integrations.modrinthToken();
    try {
      return (await axios.get("https://api.modrinth.com/v2"+path,{params,headers:{"User-Agent":UA,...(token?{Authorization:token}:{})},timeout:15000,maxRedirects:0,maxContentLength:5*1024*1024})).data;
    } catch { throw new BadRequestException("Modrinth is unavailable or rate limited; try again shortly"); }
  }
  @Get()
  async search(@Param("id") id:string,@CurrentUser() actor:AuthUser,@Query("q") q="",@Query("offset") offset="0",@Query("mode") mode="") {
    const {loader,game}=await this.context(id,actor,mode);
    const start=Math.max(0,Math.min(1000,Number(offset)||0));
    const facets=JSON.stringify([pluginInstallDirectory(loader)==="/mods/"?["project_type:mod"]:["project_type:plugin","project_type:mod"],["categories:"+loader],["versions:"+game],["server_side:required","server_side:optional"]]);
    const data=await this.query("/search",{query:q.slice(0,100),limit:20,offset:start,facets});
    // A miss upstream can still find a typo match in a bounded set of popular,
    // compatible projects. Never relax the version/loader/server-side facets.
    if(data.total_hits===0 && q.trim() && elasticEnabled()) {
      try {
        const popular=await this.query("/search",{query:"",limit:100,offset:0,index:"downloads",facets});
        const matched=await rankPluginHits(Array.isArray(popular.hits)?popular.hits:[],q,false);
        return {hits:matched.slice(start,start+20),total:matched.length};
      } catch { /* Upstream empty result remains valid if the optional expansion fails. */ }
    }
    const hits = Array.isArray(data.hits) ? data.hits : [];
    return {hits:await rankPluginHits(hits,q),total:data.total_hits??0};
  }
  private async compatibleVersions(project: string, game: string, loader: string) {
    const rows = await this.query("/project/"+project+"/version",{loaders:JSON.stringify([loader]),game_versions:JSON.stringify([game])});
    return compatiblePluginVersions(rows,project,game,loader);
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


