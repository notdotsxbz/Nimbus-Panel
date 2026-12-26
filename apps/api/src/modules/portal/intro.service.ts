import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Injectable, Logger, NotFoundException, Param, Patch, Post, Put, Query, Req, Res, ServiceUnavailableException } from "@nestjs/common";
import { InjectConnection } from "@nestjs/mongoose";
import { Connection } from "mongoose";
import type { Request, Response } from "express";
import { randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, stat, statfs } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { CurrentUser, Roles, type AuthUser } from "../../common/auth.decorators";
import { Public } from "../../common/public.decorator";
import { AuditService } from "../audit/audit.service";

export const INTRO_MAX_BYTES = 2 * 1024 ** 3;
export const INTRO_CHUNK_BYTES = 16 * 1024 ** 2;
const TIMEOUT = 2 * 60 * 60 * 1000;
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
type Kind = "video" | "audio";
type IntroSettings = { _id:string; videoSource:"default"|"upload"|"url"; videoUrl:string; audioMode:"muted"|"video"|"mp3"; videoId?:string; audioId?:string; introRevision?:number };
type Session = { id:string; owner:string; total:number; offset:number; updated:number };
const NATIVE_INTRO_REVISION=2;
const DEFAULT:IntroSettings={_id:"portal-intro",videoSource:"default",videoUrl:"",audioMode:"muted"};
const ext=(kind:Kind)=>kind==="video"?"mp4":"mp3";
const mime=(kind:Kind)=>kind==="video"?"video/mp4":"audio/mpeg";
const execute=promisify(execFile);
function kindOf(value:string):Kind {
  if(value!=="video"&&value!=="audio")throw new BadRequestException("Invalid media type");
  return value;
}
export function introVideoLink(value:unknown):string {
  if(typeof value!=="string"||value.length>2000)throw new BadRequestException("Enter a direct HTTPS MP4 URL");
  let url:URL;try{url=new URL(value);}catch{throw new BadRequestException("Enter a direct HTTPS MP4 URL");}
  if(url.protocol!=="https:"||url.username||url.password||!url.pathname.toLowerCase().endsWith(".mp4"))throw new BadRequestException("Use a public HTTPS link ending in .mp4, not a video page");
  return url.href;
}
export function validateIntroUpload(kind:Kind, name:unknown, size:unknown) {
  if(typeof name!=="string"||name.length>255||!name.toLowerCase().endsWith("."+ext(kind)))throw new BadRequestException("Only ."+ext(kind)+" files are accepted");
  if(typeof size!=="number"||!Number.isSafeInteger(size)||size<12||size>INTRO_MAX_BYTES)throw new BadRequestException("File must be between 12 bytes and 2 GiB");
}
export function introFileSignature(kind:Kind,bytes:Buffer) {
  return kind==="video"?bytes.length>=12&&bytes.subarray(4,8).toString()==="ftyp":bytes.length>=3&&(bytes.subarray(0,3).toString()==="ID3"||(bytes[0]===255&&(bytes[1]&224)===224));
}
@Injectable()
export class IntroService {
  private readonly logger=new Logger(IntroService.name);
  private readonly root=resolve(process.cwd(),".nimbus-intro");
  private readonly sessions=new Map<Kind,Session>();
  private readonly busy=new Set<Kind>();
  constructor(@InjectConnection() private readonly db:Connection,private readonly audit:AuditService){}
  private collection(){return this.db.collection<IntroSettings>("platform_settings");}
  async settings(){
    const saved=await this.collection().findOne({_id:DEFAULT._id});
    const settings={...DEFAULT,...saved};
    // This release replaces the broken legacy intro with native animation.
    // Keep uploaded media and URLs intact; an admin can select them again.
    if(saved?.introRevision!==NATIVE_INTRO_REVISION)settings.videoSource="default";
    if(settings.videoSource==="default"&&settings.audioMode==="video")settings.audioMode="muted";
    return settings;
  }
  async publicSettings(){
    const s=await this.settings();
    return {
      videoUrl:s.videoSource==="url"?s.videoUrl:s.videoSource==="upload"&&s.videoId?"/api/v1/portal/intro/media/video/"+s.videoId:"/media/logo_sliding_name.mp4",
      custom:s.videoSource!=="default",
      audioMode:s.audioMode==="mp3"&&!s.audioId?"muted":s.audioMode,
      audioUrl:s.audioMode==="mp3"&&s.audioId?"/api/v1/portal/intro/media/audio/"+s.audioId:null
    };
  }
  private admin(actor:AuthUser){if(!["owner","admin"].includes(actor.role))throw new ForbiddenException();}
  private async set(patch:Partial<IntroSettings>,actor:AuthUser,action:string){
    await this.collection().updateOne({_id:DEFAULT._id},{$set:patch},{upsert:true});
    await this.audit.log({actorId:actor.id,action,sensitive:true});
    return this.settings();
  }
  async update(body:{videoSource?:unknown;videoUrl?:unknown;audioMode?:unknown},actor:AuthUser){
    this.admin(actor);if(!body||typeof body!=="object")throw new BadRequestException("Invalid settings");const current=await this.settings();const patch:Partial<IntroSettings>={};
    if(body.videoSource!==undefined){
      if(body.videoSource!=="default"&&body.videoSource!=="upload"&&body.videoSource!=="url")throw new BadRequestException("Invalid video source");
      if(body.videoSource==="upload"&&!current.videoId)throw new BadRequestException("Upload an MP4 first");
      patch.videoSource=body.videoSource;
      patch.introRevision=NATIVE_INTRO_REVISION;
    }
    if(body.videoUrl!==undefined)patch.videoUrl=introVideoLink(body.videoUrl);
    if((patch.videoSource??current.videoSource)==="url")introVideoLink(patch.videoUrl??current.videoUrl);
    if(body.audioMode!==undefined){
      if(body.audioMode!=="muted"&&body.audioMode!=="video"&&body.audioMode!=="mp3")throw new BadRequestException("Invalid audio mode");
      if(body.audioMode==="mp3"&&!current.audioId)throw new BadRequestException("Upload an MP3 first");
      if(body.audioMode==="video"&&(patch.videoSource??current.videoSource)==="default")throw new BadRequestException("The built-in animation has no video audio; use muted or uploaded MP3.");
      patch.audioMode=body.audioMode;
    }
    if(!Object.keys(patch).length)throw new BadRequestException("No changes");
    return this.set(patch,actor,"portal.intro.updated");
  }
  private pending(kind:Kind){return resolve(this.root,"pending-"+kind+"."+ext(kind));}
  private file(kind:Kind,id:string){if(!ID.test(id))throw new NotFoundException();return resolve(this.root,kind+"-"+id+"."+ext(kind));}
  private async locked<T>(kind:Kind,fn:()=>Promise<T>){
    if(this.busy.has(kind))throw new ConflictException("Another media operation is running");
    this.busy.add(kind);try{return await fn();}finally{this.busy.delete(kind);}
  }
  private session(kind:Kind,id:string,actor:AuthUser){
    this.admin(actor);const s=this.sessions.get(kind);
    if(!s||s.id!==id||s.owner!==actor.id||Date.now()-s.updated>TIMEOUT)throw new NotFoundException("Upload expired or not found; start again");
    return s;
  }
  async start(value:string,body:{name?:unknown;size?:unknown},actor:AuthUser){
    this.admin(actor);const kind=kindOf(value);validateIntroUpload(kind,body?.name,body?.size);
    return this.locked(kind,async()=>{
      const prior=this.sessions.get(kind);
      if(prior&&prior.owner!==actor.id&&Date.now()-prior.updated<TIMEOUT)throw new ConflictException("Another administrator is uploading this media");
      await mkdir(this.root,{recursive:true,mode:0o700});
      if(this.busy.size>1)throw new ConflictException("Another media operation is running; retry shortly");
      await rm(this.pending(kind),{force:true});
      this.sessions.delete(kind);
      const disk=await statfs(this.root);
      const reserved=Array.from(this.sessions.values()).reduce((sum,s)=>sum+s.total-s.offset,0);
      if(disk.bavail*disk.bsize<reserved+(body.size as number)+128*1024**2)throw new BadRequestException("Not enough free VPS disk space for this upload");
      const handle=await open(this.pending(kind),"wx",0o600);await handle.close();
      const session:Session={id:randomUUID(),owner:actor.id,total:body.size as number,offset:0,updated:Date.now()};
      this.sessions.set(kind,session);
      return {id:session.id,chunkSize:INTRO_CHUNK_BYTES};
    });
  }
  async chunk(value:string,id:string,offset:string,req:Request,actor:AuthUser){
    const kind=kindOf(value);
    return this.locked(kind,async()=>{
      const s=this.session(kind,id,actor);
      const length=Number(req.headers["content-length"]);
      if(req.headers["content-type"]!=="application/octet-stream"||!/^\d+$/.test(offset??"")||Number(offset)!==s.offset||!Number.isSafeInteger(length)||length<1||length>INTRO_CHUNK_BYTES||s.offset+length>s.total)throw new BadRequestException("Invalid chunk size or offset");
      const handle=await open(this.pending(kind),"r+");let count=0;
      try{
        if((await handle.stat()).size!==s.offset)throw new ConflictException("Upload state changed; start again");
        for await(const bytes of req){
          const buffer=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes);
          if(count+buffer.length>length)throw new BadRequestException("Chunk too large");
          let written=0;
          while(written<buffer.length){const result=await handle.write(buffer,written,buffer.length-written,s.offset+count+written);if(!result.bytesWritten)throw Error("Disk write failed");written+=result.bytesWritten;}
          count+=buffer.length;
        }
        if(req.aborted||count!==length)throw new BadRequestException("Incomplete chunk");
        s.offset+=count;s.updated=Date.now();return {offset:s.offset};
      }catch(error){await handle.truncate(s.offset);throw error;}finally{await handle.close();}
    });
  }
  private async validateFile(kind:Kind,path:string){
    const handle=await open(path,"r");const bytes=Buffer.alloc(12);
    try{await handle.read(bytes,0,bytes.length,0);}finally{await handle.close();}
    if(!introFileSignature(kind,bytes))throw new BadRequestException("File is not valid "+ext(kind).toUpperCase());
    try{
      const result=await execute("ffprobe",["-v","error","-protocol_whitelist","file,pipe","-f",kind==="video"?"mov":"mp3","-show_entries","format=format_name:stream=codec_type,codec_name","-of","json",path],{timeout:20000,maxBuffer:128*1024});
      const data=JSON.parse(result.stdout.toString()) as {streams?:{codec_type:string;codec_name:string}[]};
      if(!data.streams?.some(s=>kind==="video"?s.codec_type==="video":s.codec_type==="audio"&&s.codec_name==="mp3"))throw Error("Invalid media stream");
    }catch(error){
      if((error as NodeJS.ErrnoException).code==="ENOENT")throw new ServiceUnavailableException("Media validator unavailable. Ask the VPS operator to install ffmpeg.");
      throw new BadRequestException("Invalid or unsupported "+ext(kind).toUpperCase()+" media");
    }
  }
  async finish(value:string,id:string,actor:AuthUser){
    const kind=kindOf(value);
    return this.locked(kind,async()=>{
      const s=this.session(kind,id,actor);const pending=this.pending(kind);
      if(s.offset!==s.total||(await stat(pending)).size!==s.total)throw new BadRequestException("Upload incomplete");
      await this.validateFile(kind,pending);
      const previous=await this.settings();const published=this.file(kind,id);
      await rename(pending,published);
      try{
        await this.collection().updateOne({_id:DEFAULT._id},{$set:kind==="video"?{videoId:id,videoSource:"upload",introRevision:NATIVE_INTRO_REVISION}:{audioId:id,audioMode:"mp3"}},{upsert:true});
      }catch(error){await rm(published,{force:true});this.sessions.delete(kind);throw error;}
      this.sessions.delete(kind);
      const old=kind==="video"?previous.videoId:previous.audioId;
      if(old&&old!==id&&ID.test(old))await rm(this.file(kind,old),{force:true}).catch(()=>this.logger.warn("Could not remove previous intro media"));
      await this.audit.log({actorId:actor.id,action:"portal.intro."+kind+".published",sensitive:true});
      return this.settings();
    });
  }
  async cancel(value:string,id:string,actor:AuthUser){
    const kind=kindOf(value);
    return this.locked(kind,async()=>{this.session(kind,id,actor);await rm(this.pending(kind),{force:true});this.sessions.delete(kind);return {ok:true};});
  }
  async media(value:string,id:string,res:Response){
    const kind=kindOf(value);const path=this.file(kind,id);const current=await this.settings();
    if((kind==="video"?current.videoId:current.audioId)!==id)throw new NotFoundException();
    res.setHeader("Content-Type",mime(kind));res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Cache-Control","public, max-age=300");
    // Express rejects dot-prefixed path components by default. Resolve only the
    // validated published basename relative to the private, fixed storage root.
    res.sendFile(basename(path),{root:this.root,dotfiles:"deny",cacheControl:false,acceptRanges:true},error=>{
      if(error){if(!res.headersSent)res.status((error as {status?:number}).status??404).end();else res.end();}
    });
  }
}
@Controller("portal/intro")
export class IntroController {
  constructor(private readonly intro:IntroService){}
  @Public() @Get() publicSettings(){return this.intro.publicSettings();}
  @Roles("owner","admin") @Get("settings") settings(){return this.intro.settings();}
  @Roles("owner","admin") @Patch("settings") update(@Body() body:{videoSource?:unknown;videoUrl?:unknown;audioMode?:unknown},@CurrentUser() actor:AuthUser){return this.intro.update(body,actor);}
  @Roles("owner","admin") @Post("uploads/:kind") start(@Param("kind") kind:string,@Body() body:{name?:unknown;size?:unknown},@CurrentUser() actor:AuthUser){return this.intro.start(kind,body,actor);}
  @Roles("owner","admin") @Put("uploads/:kind/:id") chunk(@Param("kind") kind:string,@Param("id") id:string,@Query("offset") offset:string,@Req() req:Request,@CurrentUser() actor:AuthUser){return this.intro.chunk(kind,id,offset,req,actor);}
  @Roles("owner","admin") @Post("uploads/:kind/:id/finish") finish(@Param("kind") kind:string,@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.intro.finish(kind,id,actor);}
  @Roles("owner","admin") @Delete("uploads/:kind/:id") cancel(@Param("kind") kind:string,@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.intro.cancel(kind,id,actor);}
  @Public() @Get("media/:kind/:id") media(@Param("kind") kind:string,@Param("id") id:string,@Res() res:Response){return this.intro.media(kind,id,res);}
}
