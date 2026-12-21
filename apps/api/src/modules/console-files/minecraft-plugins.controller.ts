import { BadRequestException, Body, Controller, Get, Param, Post, Query } from "@nestjs/common";
import { createHash } from "node:crypto";
import axios from "axios";
import { CurrentUser, type AuthUser } from "../../common/auth.decorators";
import { IntegrationsService } from "../integrations/integrations.service";
import { NodesService } from "../nodes/nodes.service";
import { ServicesService } from "../services/services.service";
import { AuditService } from "../audit/audit.service";

const UA = "Nimbus-Panel/1.0 (https://github.com/notdotsxbz/Nimbus-Panel)";
const maxFile = 100 * 1024 * 1024;
export function pluginLoader(software: string) {
  return ({ "minecraft-paper":"paper", "minecraft-purpur":"purpur", "minecraft-folia":"folia", "minecraft-spigot":"spigot" } as Record<string,string>)[software];
}
export function validatedPluginFile(version: any, projectId: string, game: string, loader: string) {
  if (version?.project_id !== projectId || !version.game_versions?.includes(game) || !version.loaders?.includes(loader))
    throw new BadRequestException("Plugin version is not compatible with this server");
  const file = version.files?.find((f:any)=>f.primary) ?? version.files?.[0];
  if (!file || !/^[a-zA-Z0-9][a-zA-Z0-9_.+()-]{0,199}\.jar$/i.test(file.filename) ||
      !/^[a-f0-9]{128}$/i.test(file.hashes?.sha512 ?? "") || !Number.isInteger(file.size) || file.size <= 0 || file.size > maxFile)
    throw new BadRequestException("No supported verified JAR file");
  const url = new URL(file.url);
  if (url.protocol !== "https:" || url.hostname !== "cdn.modrinth.com" || url.port || url.username || url.password)
    throw new BadRequestException("Unexpected Modrinth download source");
  return file as {filename:string;url:string;size:number;hashes:{sha512:string}};
}

@Controller("services/:id/plugins")
export class MinecraftPluginsController {
  constructor(private readonly services: ServicesService, private readonly nodes: NodesService,
    private readonly integrations: IntegrationsService, private readonly audit: AuditService) {}
  private async context(id:string, actor:AuthUser) {
    const service = await this.services.get(id,actor);
    const loader = pluginLoader(service.software ?? "");
    if(service.type !== "minecraft" || !loader || !service.softwareVersion) throw new BadRequestException("Select a supported plugin server (Paper, Purpur, Folia or Spigot) in Software first");
    return {service, loader, game:service.softwareVersion};
  }
  private async query(path:string, params?:Record<string,string|number>) {
    const token = await this.integrations.modrinthToken();
    try {
      return (await axios.get("https://api.modrinth.com/v2"+path,{params,headers:{"User-Agent":UA,...(token?{Authorization:token}:{})},timeout:15000,maxRedirects:0,maxContentLength:5*1024*1024})).data;
    } catch { throw new BadRequestException("Modrinth is unavailable or rate limited; try again shortly"); }
  }
  @Get()
  async search(@Param("id") id:string,@CurrentUser() actor:AuthUser,@Query("q") q="",@Query("offset") offset="0") {
    const {loader,game}=await this.context(id,actor);
    const data=await this.query("/search",{query:q.slice(0,100),limit:20,offset:Math.max(0,Math.min(1000,Number(offset)||0)),facets:JSON.stringify([["project_type:plugin","project_type:mod"],["categories:"+loader],["versions:"+game],["server_side:required","server_side:optional"]])});
    return {hits:data.hits??[],total:data.total_hits??0};
  }
  @Get(":project/versions")
  async versions(@Param("id") id:string,@Param("project") project:string,@CurrentUser() actor:AuthUser) {
    const {loader,game}=await this.context(id,actor);
    if(!/^[A-Za-z0-9]{1,32}$/.test(project)) throw new BadRequestException("Invalid project ID");
    const rows=await this.query("/project/"+project+"/version",{loaders:JSON.stringify([loader]),game_versions:JSON.stringify([game])});
    return Array.isArray(rows)?rows.filter((v:any)=>v.project_id===project).map((v:any)=>({id:v.id,name:v.name,version_number:v.version_number,version_type:v.version_type})): [];
  }
  @Post("install")
  async install(@Param("id") id:string,@CurrentUser() actor:AuthUser,@Body() body:{projectId:string;versionId:string}) {
    const {service,loader,game}=await this.context(id,actor);
    if(!/^[A-Za-z0-9]{1,32}$/.test(body.projectId)||!/^[A-Za-z0-9]{1,32}$/.test(body.versionId)) throw new BadRequestException("Invalid project/version");
    if(service.status==="suspended"||service.deletionPending||["installing","updating"].includes(service.status)) throw new BadRequestException("Service unavailable for plugin installation");
    const project=await this.query("/project/"+body.projectId);
    if(!["plugin","mod"].includes(project.project_type) || project.server_side==="unsupported") throw new BadRequestException("Not a server plugin");
    const file=validatedPluginFile(await this.query("/version/"+body.versionId),body.projectId,game,loader);
    let data:Buffer;
    try { data=Buffer.from((await axios.get(file.url,{responseType:"arraybuffer",timeout:120000,maxRedirects:0,maxContentLength:maxFile,headers:{"User-Agent":UA}})).data); }
    catch {throw new BadRequestException("Plugin download failed");}
    if(data.length!==file.size || createHash("sha512").update(data).digest("hex")!==file.hashes.sha512.toLowerCase()) throw new BadRequestException("Plugin checksum mismatch");
    const node=await this.nodes.get(service.nodeId.toString());
    await this.nodes.uploadServiceFile(node,service._id.toString(),"/plugins/"+file.filename,data);
    await this.audit.log({actorId:actor.id,action:"plugins.install",targetId:id,detail:file.filename});
    return {filename:file.filename,restartRequired:true};
  }
}
