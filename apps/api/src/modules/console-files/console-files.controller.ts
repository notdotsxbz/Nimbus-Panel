import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { BadRequestException, Body, Controller, Get, HttpException, Param, Post, Query, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { CurrentUser, Roles, type AuthUser } from "../../common/auth.decorators";
import { AuditService } from "../audit/audit.service";
import { NodesService } from "../nodes/nodes.service";
import { parsePlayerList, parsePlayerData, playerName, playerRoster, playerActionCommand } from "./minecraft-players";
import { optimizeProperties } from "./minecraft-optimization";
import type { ServicePermission } from "../services/service-permissions";
import { ServicesService } from "../services/services.service";

/**
 * Universal console + file manager proxy. Every operation is:
 *  - ownership-checked server-side (customers touch only their own services)
 *  - relayed to the node agent over the authenticated agent API
 *  - audited when destructive
 * The panel never exposes agent credentials to the browser.
 */
@Controller()
export class ConsoleFilesController {
  constructor(
    private readonly services: ServicesService,
    private readonly nodes: NodesService,
    private readonly audit: AuditService,
  ) {}

  private async agentTarget(id: string, user: AuthUser, permission: ServicePermission | ServicePermission[]) {
    const service = await this.services.get(id, user, permission); // ownership enforced here
    const node = await this.nodes.get((service.nodeId as { _id: unknown }).toString());
    return { service, node };
  }

  // ── Console ──────────────────────────────────────────────────────

  @Get("services/:id/console/logs")
  async logs(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Query("tail") tail = "300",
  ) {
    const { service, node } = await this.agentTarget(id,user,["logs","console"]);
    const safeTail = Math.min(Math.max(parseInt(tail, 10) || 300, 1), 2000);
    const out = await this.nodes.agentCall(node, `/logs/${service._id}?tail=${safeTail}`, undefined, "GET");
    return out;
  }

  @Post("services/:id/console/exec")
  async exec(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: { command?: string },
  ) {
    if (typeof dto.command !== "string" || !dto.command.trim() || dto.command.length > 500 || /[\r\n\x00]/.test(dto.command)) {
      throw new BadRequestException("Command must be 1–500 characters");
    }
    const { service, node } = await this.agentTarget(id,user,"console");
    const minecraft = service.type === "minecraft";
    const out = await this.nodes.agentCall(node, `/exec/${service._id}`, {
      command: dto.command,
      minecraft,
    });
    if (out?.error) throw new BadRequestException(out.lines?.join(" ") || "Console command failed");
    await this.audit.log({
      actorId: user.id,
      action: "console.exec",
      targetId: id,
      detail: dto.command.slice(0, 120),
    });
    return out;
  }

  private async playerCommand(service:any,node:any,command:string) {
    const out=await this.nodes.agentCall(node,`/exec/${service._id}`,{command,minecraft:true});
    if(out?.error||!Array.isArray(out?.lines))throw new BadRequestException("Minecraft console is not available");
    return out.lines.join("\n").replace(/\x1b\[[0-9;]*m/g,"").replace(/§[0-9a-fk-or]/gi,"");
  }

  private async playerRosters(service:any,node:any) {
    const files=["whitelist.json","banned-players.json","ops.json"];
    return Promise.all(files.map(async file=>{
      try {const result=await this.nodes.agentCall(node,`/files/${service._id}/read?path=${encodeURIComponent("/"+file)}`,undefined,"GET");return playerRoster(result?.content);}
      catch{return null;}
    }));
  }

  @Get("services/:id/players")
  async players(@Param("id") id:string,@CurrentUser() user:AuthUser){
    const {service,node}=await this.agentTarget(id,user,"players");
    if(service.type!=="minecraft")throw new BadRequestException("Minecraft service required");
    const text=await this.playerCommand(service,node,"list");
    let list;
    try{list=parsePlayerList(text);}catch{throw new BadRequestException("Player list is unavailable for this Minecraft software or server language");}
    const rosters=await this.playerRosters(service,node);
    const online=new Set(list.players.map(p=>p.toLowerCase()));
    const known=new Map<string,string>();
    for(const name of rosters.flatMap(r=>r??[]))if(!online.has(name.toLowerCase()))known.set(name.toLowerCase(),name);
    return {...list,knownPlayers:[...known.values()].sort()};
  }

  @Get("services/:id/players/:name")
  async player(@Param("id") id:string,@Param("name") name:string,@CurrentUser() user:AuthUser){
    if(!playerName.test(name))throw new BadRequestException("Invalid Minecraft player name");
    const {service,node}=await this.agentTarget(id,user,"players");
    if(service.type!=="minecraft")throw new BadRequestException("Minecraft service required");
    let list;
    try{list=parsePlayerList(await this.playerCommand(service,node,"list"));}catch{throw new BadRequestException("Player list unavailable");}
    const online=list.players.some(p=>p.toLowerCase()===name.toLowerCase());
    const rosters=await this.playerRosters(service,node);
    const controls=rosters.map(r=>r===null?null:r.some(p=>p.toLowerCase()===name.toLowerCase()));
    if(!online&&!controls.some(Boolean))throw new BadRequestException("Player is not in the online or managed player lists");
    const fields=["Health","foodLevel","Dimension","Pos","playerGameType","Inventory","EnderItems"];
    const rows=online?await Promise.all(fields.map(async field=>[field,await this.playerCommand(service,node,"data get entity "+name+" "+field).catch(()=>"")])):[];
    return {name,online,...parsePlayerData(Object.fromEntries(rows)),whitelisted:controls[0],banned:controls[1],operator:controls[2]};
  }

  @Post("services/:id/players/:name/action")
  async playerAction(@Param("id") id:string,@Param("name") name:string,@CurrentUser() user:AuthUser,@Body() body:{action?:string}){
    const command=playerActionCommand(name,body?.action);
    if(!command)throw new BadRequestException("Invalid player action");
    await this.services.get(id,user,"console");
    const {service,node}=await this.agentTarget(id,user,"players");
    if(service.type!=="minecraft"||service.deletionPending||service.status==="suspended"||service.subscriptionStatus==="expired")throw new BadRequestException("Minecraft service unavailable");
    const response=await this.playerCommand(service,node,command);
    await this.audit.log({actorId:user.id,action:"players.command",targetId:id,detail:body.action+" "+name});
    return {response};
  }

  @Post("services/:id/optimize")
  async optimize(@Param("id") id: string, @CurrentUser() user: AuthUser, @Body() body?: { expectedPlayers?: number }) {
    const { service, node } = await this.agentTarget(id,user,["properties","files"]);
    if (service.type !== "minecraft" || !/^minecraft-(vanilla|paper|purpur|spigot|folia|fabric|quilt|forge|neoforge)$/.test(service.software ?? "")) throw new BadRequestException("Optimization supports managed Java Minecraft servers.");
    if (service.status !== "offline") throw new BadRequestException("Stop the server before optimizing.");
    const metrics = await this.nodes.agentCall(node, `/services/${service._id}/metrics`, undefined, "GET");
    if (metrics?.running !== false) throw new BadRequestException("Could not confirm that the server is stopped.");
    const base = `/files/${service._id}`;
    const original = await this.nodes.agentCall(node, base + "/read?path=%2Fserver.properties", undefined, "GET");
    if (typeof original?.content !== "string" || !original.content.trim()) throw new BadRequestException("Existing server.properties is unavailable.");
    // The server is stopped, so its live player count would be zero. Use the
    // requested peak or the configured player capacity if none was supplied.
    const configuredMax = Number(/^\s*max-players\s*=\s*(\d+)\s*$/m.exec(original.content)?.[1] ?? 1);
    const expectedPlayers = body?.expectedPlayers ?? Math.min(10000, Math.max(1, configuredMax));
    if (!Number.isInteger(expectedPlayers) || expectedPlayers < 1 || expectedPlayers > 10000) throw new BadRequestException("Expected player count must be between 1 and 10000.");
    const optimized = optimizeProperties(original.content, service.ramMb, service.cpuPercent, expectedPlayers);
    if (!Object.keys(optimized.changes).length) return { changes: {}, backup: null, expectedPlayers };
    const backup = "/server.properties.pre-optimize-" + Date.now() + ".bak";
    const saved = await this.nodes.agentCall(node, base + "/write?path=" + encodeURIComponent(backup), { content: original.content });
    if (saved?.ok !== true) throw new BadRequestException("Could not confirm the properties backup.");
    const written = await this.nodes.agentCall(node, base + "/write?path=%2Fserver.properties", { content: optimized.content });
    if (written?.ok !== true) throw new BadRequestException("Could not confirm optimization. Original settings are saved at " + backup);
    await this.audit.log({ actorId: user.id, action: "minecraft.optimize", targetId: id, detail: JSON.stringify({ expectedPlayers, changes: optimized.changes }) });
    return { changes: optimized.changes, backup, expectedPlayers };
  }


  private async worldState(id: string, user: AuthUser) {
    const {service,node}=await this.agentTarget(id,user,"worlds");
    if(service.type!=="minecraft")throw new BadRequestException("Minecraft service required");
    const base="/files/"+service._id;
    const original=await this.nodes.agentCall(node,base+"/read?path=%2Fserver.properties",undefined,"GET");
    if(typeof original?.content!=="string"||!original.content.trim())throw new BadRequestException("Server properties unavailable");
    const content:string=original.content;
    const read=(key:string)=>content.split(/\r?\n/).filter(line=>line.startsWith(key+"=")).at(-1)?.slice(key.length+1)??"";
    const name=read("level-name")||"world";
    if(!/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/.test(name)||["plugins","mods","logs","config","libraries","versions","cache"].includes(name.toLowerCase()))throw new BadRequestException("Custom world path is not supported by world manager; use Files");
    const entries=await this.nodes.agentCall(node,base+"/list?path=%2F",undefined,"GET");
    if(!Array.isArray(entries?.entries))throw new BadRequestException("World directory list unavailable");
    // Require level.dat inside the primary directory; avoid unrelated folders.
    const candidates=[name,name+"_nether",name+"_the_end"];
    const folders:string[]=[];
    for(const candidate of candidates){
      if(!entries.entries.some((e:any)=>e.name===candidate&&e.type==="dir"))continue;
      const dir=await this.nodes.agentCall(node,base+"/list?path="+encodeURIComponent("/"+candidate),undefined,"GET");
      if(Array.isArray(dir?.entries)&&dir.entries.some((e:any)=>e.name==="level.dat"&&e.type==="file"))folders.push(candidate);
    }
    const metrics=await this.nodes.agentCall(node,"/services/"+service._id+"/metrics",undefined,"GET").catch(()=>null);
    return {service,node,base,content,name,seed:read("level-seed"),folders,stopped:service.status==="offline"&&metrics?.running===false};
  }

  @Get("services/:id/worlds")
  async worlds(@Param("id") id:string,@CurrentUser() user:AuthUser){
    const {name,seed,folders,stopped}=await this.worldState(id,user);
    return {name,seed,folders,stopped};
  }
  @Post("services/:id/worlds/seed")
  async worldSeed(@Param("id") id:string,@CurrentUser() user:AuthUser,@Body() dto:{seed?:string}){
    if(typeof dto.seed!=="string"||dto.seed.length>128||/[\x00-\x1f\\]/.test(dto.seed))throw new BadRequestException("Invalid seed (up to 128 characters, no control characters or backslashes)");
    const {node,base,content,stopped}=await this.worldState(id,user);
    if(!stopped)throw new BadRequestException("Stop the server first and verify its status");
    const next=content.split(/\r?\n/).filter(line=>!line.startsWith("level-seed=")).join("\n").trimEnd()+"\nlevel-seed="+dto.seed+"\n";
    const result=await this.nodes.agentCall(node,base+"/write?path=%2Fserver.properties",{content:next});
    if(result?.ok!==true)throw new BadRequestException("Could not confirm seed change");
    await this.audit.log({actorId:user.id,action:"minecraft.world.seed",targetId:id});
    return {message:"Seed saved. Existing worlds are unchanged."};
  }
  private async archiveWorlds(id:string,user:AuthUser,requested?:string){
    const {service,node,base,folders,stopped}=await this.worldState(id,user);
    if(!stopped)throw new BadRequestException("Stop the server first and verify its status");
    const targets=requested===undefined?folders:folders.filter(name=>name===requested);
    if(!targets.length)throw new BadRequestException("No matching active world folders");
    const moved:string[]=[];
    const suffix=randomUUID();
    for(const name of targets){
      try{
        const current=await this.services.get(id,user,"worlds");
        const metrics=await this.nodes.agentCall(node,"/services/"+service._id+"/metrics",undefined,"GET");
        if(current.status!=="offline"||metrics?.running!==false)throw new Error("Server no longer confirmed stopped");
        const to="/"+name+".archive-"+suffix;
        const result=await this.nodes.agentCall(node,base+"/rename?path="+encodeURIComponent("/"+name),{to});
        if(result?.ok!==true)throw new Error("Rename unconfirmed");
        moved.push(to);
        await this.audit.log({actorId:user.id,action:"minecraft.world.archive",targetId:id,detail:name+" → "+to,sensitive:true});
      }catch{throw new BadRequestException("Archive interrupted. Archived before interruption: "+(moved.join(", ")||"none")+". Inspect Files before starting.");}
    }
    return {message:"Archived "+moved.join(", ")+". Start the server to generate missing worlds."};
  }
  @Post("services/:id/worlds/archive")
  async archiveWorld(@Param("id") id:string,@CurrentUser() user:AuthUser,@Body() dto:{name?:string}){
    if(typeof dto.name!=="string"||!dto.name)throw new BadRequestException("World name required");
    return this.archiveWorlds(id,user,dto.name);
  }
  @Post("services/:id/worlds/regenerate")
  async regenerateWorld(@Param("id") id:string,@CurrentUser() user:AuthUser){
    return this.archiveWorlds(id,user);
  }

  // ── File manager ─────────────────────────────────────────────────

  @Get("services/:id/files")
  async list(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Query("path") path = "/",
  ) {
    const { service, node } = await this.agentTarget(id,user,"files");
    return this.nodes.agentCall(node, `/files/${service._id}/list?path=${encodeURIComponent(path)}`, undefined, "GET");
  }

  @Get("services/:id/files/content")
  async read(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Query("path") path: string,
  ) {
    const { service, node } = await this.agentTarget(id,user,path==="/server.properties"?["properties","files"]:"files");
    return this.nodes.agentCall(node, `/files/${service._id}/read?path=${encodeURIComponent(path)}`, undefined, "GET");
  }

  @Post("services/:id/files/upload")
  async upload(@Param("id") id: string, @CurrentUser() user: AuthUser, @Query("path") path: string, @Req() req: Request) {
    const { service, node } = await this.agentTarget(id,user,path==="/server-icon.png"?["properties","files"]:"files");
    const limit = 100 * 1024 * 1024;
    const size = Number(req.headers["content-length"]);
    if (!path || path === "/" || req.headers["content-type"] !== "application/octet-stream" ||
        !Number.isSafeInteger(size) || size < 0 || size > limit) throw new BadRequestException("Upload must be a binary file of at most 100 MiB");
    const result = await this.nodes.uploadServiceFile(node, service._id.toString(), path, req, size);
    await this.audit.log({ actorId: user.id, action: "files.upload", targetId: id, detail: path });
    return result;
  }

  @Post("services/:id/files/write")
  async write(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: { path?: string; content?: string },
  ) {
    const { service, node } = await this.agentTarget(id,user,dto.path==="/server.properties"?["properties","files"]:"files");
    const out = await this.nodes.agentCall(node, `/files/${service._id}/write?path=${encodeURIComponent(dto.path ?? "/")}`, { content: dto.content ?? "" });
    await this.audit.log({ actorId: user.id, action: "files.write", targetId: id, detail: dto.path });
    return out;
  }

  @Post("services/:id/files/mkdir")
  async mkdir(
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: { path?: string },
  ) {
    const { service, node } = await this.agentTarget(id,user,"files");
    return this.nodes.agentCall(node, `/files/${service._id}/mkdir?path=${encodeURIComponent(dto.path ?? "/")}`, {});
  }

  @Post("services/:id/files/delete")
  async remove(
    @Req() _req: Request,
    @Param("id") id: string,
    @CurrentUser() user: AuthUser,
    @Body() dto: { path?: string },
  ) {
    const { service, node } = await this.agentTarget(id,user,"files");
    const path=this.filePath(dto?.path);
    let out;
    try{out=await this.nodes.agentCall(node, `/files/${service._id}/recycle?path=${encodeURIComponent(path)}`, {}, "POST",27000);}catch(error){this.fileFailure(error);}
    if(out?.ok!==true)throw new BadRequestException("Node did not confirm recycling; no permanent-delete fallback");
    await this.audit.log({ actorId: user.id, action: "files.recycle", targetId: id, detail: dto.path, sensitive: true });
    return out;
  }

  @Get("services/:id/files/recycle")
  async recycleList(@Param("id") id:string,@CurrentUser() user:AuthUser){
    const {service,node}=await this.agentTarget(id,user,"files");
    try{return await this.nodes.agentCall(node,`/files/${service._id}/recycle-list`,undefined,"GET");}catch(error){this.fileFailure(error);}
  }
  @Post("services/:id/files/recycle/restore")
  async recycleRestore(@Param("id") id:string,@CurrentUser() user:AuthUser,@Body() dto:{id?:string}){
    return this.recycleAction(id,user,dto?.id,"restore");
  }
  @Post("services/:id/files/recycle/purge")
  @Roles("owner","admin")
  async recyclePurge(@Param("id") id:string,@CurrentUser() user:AuthUser,@Body() dto:{id?:string}){
    return this.recycleAction(id,user,dto?.id,"purge");
  }
  private async recycleAction(id:string,user:AuthUser,entry:unknown,action:"restore"|"purge"){
    if(typeof entry!=="string"||!/^[a-f0-9]{32}$/.test(entry))throw new BadRequestException("Invalid recycle entry");
    const {service,node}=await this.agentTarget(id,user,"files");
    let result;
    try{result=await this.nodes.agentCall(node,`/files/${service._id}/recycle-${action}`,{id:entry},"POST",27000);}catch(error){this.fileFailure(error);}
    if(result?.ok!==true)throw new BadRequestException("Node did not confirm recycle operation");
    await this.audit.log({actorId:user.id,action:"files.recycle."+action,targetType:"service",targetId:id,sensitive:true});
    return result;
  }
  private filePath(value: unknown): string {
    if (typeof value !== "string" || !value.startsWith("/") || value.length > 4096 ||
        /[\\\x00-\x1f\x7f]/.test(value) ||
        value.slice(1).split("/").some(p => !p || p === "." || p === ".." || Buffer.byteLength(p) > 255)) {
      throw new BadRequestException("Use an absolute file path inside the service, not the root directory.");
    }
    return value;
  }

  private fileFailure(error: unknown): never {
    const response = (error as { response?: { status?: number; data?: { destroy?: () => void } } })?.response;
    response?.data?.destroy?.();
    const status = response?.status;
    if (status === 409) throw new HttpException("Destination already exists. Choose a different name.", 409);
    if (status === 413) throw new HttpException("Operation exceeds 100 MiB or 4096 entries.", 413);
    if (status === 429) throw new HttpException("The node is busy. Try again shortly.", 429);
    if (status === 404) throw new HttpException("File or operation unavailable. Check that the node agent is updated.", 404);
    if (status === 400) throw new BadRequestException("Check the source and destination paths, permissions, and file types.");
    throw new HttpException("The node could not complete the file operation. Check the file list before retrying.", 502);
  }

  private async fileOperation(id: string, user: AuthUser, op: "rename" | "move" | "copy" | "compress", dto: { path?: string; to?: string }) {
    const { service, node } = await this.agentTarget(id,user,"files");
    const source = this.filePath(dto?.path);
    const to = this.filePath(dto?.to);
    if (source === to || to.startsWith(source + "/")) throw new BadRequestException("Choose a different destination outside the source.");
    if (op === "compress" && !to.toLowerCase().endsWith(".zip")) throw new BadRequestException("Archive name must end in .zip.");
    let result;
    try {
      result = await this.nodes.agentCall(node, "/files/"+service._id+"/"+op+"?path="+encodeURIComponent(source), { to }, "POST", 27_000);
    } catch (error) { this.fileFailure(error); }
    if (result?.ok !== true) throw new BadRequestException("Node did not confirm the file operation.");
    await this.audit.log({ actorId: user.id, action: "files." + op, targetId: id, detail: source + " → " + to });
    return result;
  }

  @Post("services/:id/files/rename")
  rename(@Param("id") id: string, @CurrentUser() user: AuthUser, @Body() dto: {path?:string;to?:string}) {
    return this.fileOperation(id,user,"rename",dto);
  }
  @Post("services/:id/files/move")
  move(@Param("id") id: string, @CurrentUser() user: AuthUser, @Body() dto: {path?:string;to?:string}) {
    return this.fileOperation(id,user,"move",dto);
  }
  @Post("services/:id/files/copy")
  copy(@Param("id") id: string, @CurrentUser() user: AuthUser, @Body() dto: {path?:string;to?:string}) {
    return this.fileOperation(id,user,"copy",dto);
  }
  @Post("services/:id/files/compress")
  compress(@Param("id") id: string, @CurrentUser() user: AuthUser, @Body() dto: {path?:string;to?:string}) {
    return this.fileOperation(id,user,"compress",dto);
  }

  @Get("services/:id/files/download")
  async download(@Param("id") id: string, @CurrentUser() user: AuthUser, @Query("path") path: string, @Res() res: Response) {
    const {service,node} = await this.agentTarget(id,user,"files");
    const source = this.filePath(path);
    const abort = new AbortController();
    const onClose = () => abort.abort();
    res.once("close",onClose);
    const timer = setTimeout(onClose,120_000);
    try {
      const upstream = await this.nodes.streamServiceFile(node,service._id.toString(),source,abort.signal);
      const size = Number(upstream.headers["content-length"]);
      if (!Number.isSafeInteger(size) || size < 0 || size > 100*1024*1024) {
        upstream.data.destroy();
        throw new HttpException("Download exceeds 100 MiB or has an invalid size.",413);
      }
      const name = source.split("/").pop()! + (upstream.headers["x-nimbus-archive"] === "zip" ? ".zip" : "");
      const encoded = encodeURIComponent(name).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16));
      res.setHeader("Content-Type","application/octet-stream");
      res.setHeader("Content-Disposition", "attachment; filename*=UTF-8''" + encoded);
      res.setHeader("Content-Length",String(size));
      res.setHeader("Cache-Control","private, no-store");
      res.setHeader("X-Content-Type-Options","nosniff");
      await this.audit.log({actorId:user.id,action:"files.download",targetId:id,detail:source});
      await pipeline(upstream.data,res);
    } catch (error) {
      if (res.headersSent || res.destroyed) { res.destroy(); return; }
      res.removeHeader("Content-Length"); res.removeHeader("Content-Disposition"); res.removeHeader("Content-Type");
      if (error instanceof HttpException) throw error;
      this.fileFailure(error);
    } finally {
      clearTimeout(timer);
      abort.abort();
      res.off("close",onClose);
    }
  }
}
