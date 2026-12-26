import { BadRequestException, ConflictException, Injectable, UnauthorizedException, ServiceUnavailableException } from "@nestjs/common";
import { InjectModel, Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { randomBytes, randomInt, createHmac, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env";
import { User } from "../users/user.schema";
import { AuditService } from "../audit/audit.service";
import { IntegrationsService } from "../integrations/integrations.service";
import { renderDiscordOtpCard } from "./discord-otp-card";
type Purpose = "login" | "enable" | "disable";
@Schema({collection:"discord_mfa_challenges"})
export class DiscordChallenge {
  @Prop({type:Types.ObjectId,required:true}) userId!: Types.ObjectId;
  @Prop({type:String,required:true,enum:["login","enable","disable"]}) purpose!: Purpose;
  @Prop({required:true}) discordId!: string;
  @Prop({required:true,unique:true}) challenge!: string;
  @Prop({required:true}) otpHash!: string;
  @Prop({required:true}) tokenVersion!: number;
  @Prop({required:true}) sentAt!: Date;
  @Prop({required:true}) expiresAt!: Date;
  @Prop({default:0}) attempts!: number;
  @Prop() consumedAt?: Date;
}
export const DiscordChallengeSchema=SchemaFactory.createForClass(DiscordChallenge);
DiscordChallengeSchema.index({userId:1,purpose:1},{unique:true});
DiscordChallengeSchema.index({expiresAt:1},{expireAfterSeconds:0});
@Injectable()
export class DiscordMfa {
  constructor(@InjectModel(User.name) private readonly users:Model<User>,@InjectModel(DiscordChallenge.name) private readonly challenges:Model<DiscordChallenge>,private readonly audit:AuditService,private readonly integrations:IntegrationsService){}
  async configured(){return Boolean(await this.integrations.discordMfaToken());}
  private hash(value:string){return createHmac("sha256",env.integrationEncryptionKey).update(value).digest("hex");}
  private async account(id:string){const user=await this.users.findById(id).select("+discordMfaId +tokenVersion");if(!user||user.deletedAt||user.suspended)throw new UnauthorizedException();return user;}
  async status(id:string){const user=await this.account(id);return {configured:await this.configured(),enabled:Boolean(user.discordMfaId),oauthConfigured:Boolean(await this.integrations.discordOAuthCredentials())};}
  async loginChallenge(id:string){const user=await this.account(id);if(!user.discordMfaId)return null;return this.issue(id,user.discordMfaId,"login",user.tokenVersion??0);}
  async setup(id:string,discordId:string,disable:boolean){
    const user=await this.account(id);
    if(disable){if(!user.discordMfaId)throw new BadRequestException("Discord MFA not enabled");return this.issue(id,user.discordMfaId,"disable",user.tokenVersion??0);}
    if(user.discordMfaId)throw new ConflictException("Disable the current second factor before changing it");
    if(typeof discordId!=="string"||!/^[0-9]{17,20}$/.test(discordId))throw new BadRequestException("Enter a Discord user ID");
    return this.issue(id,discordId,"enable",user.tokenVersion??0);
  }
  private oauthStateTag(id:string,version:number,clientId:string,payload:string){
    return createHmac("sha256",env.integrationEncryptionKey).update("discord-oauth:"+id+":"+version+":"+clientId+":"+payload).digest("base64url");
  }
  async oauthStart(id:string){
    const user=await this.account(id),config=await this.integrations.discordOAuthCredentials();
    if(user.discordMfaId)throw new ConflictException("Discord MFA is already enabled");
    if(!config||!(await this.configured()))throw new ServiceUnavailableException("Discord account linking is not configured");
    const payload=Date.now().toString(36)+"."+randomBytes(24).toString("base64url");
    const state=payload+"."+this.oauthStateTag(id,user.tokenVersion??0,config.clientId,payload);
    const url=new URL("https://discord.com/oauth2/authorize");
    url.search=new URLSearchParams({client_id:config.clientId,response_type:"code",scope:"identify",redirect_uri:this.integrations.discordOAuthRedirect(),state,prompt:"consent"}).toString();
    return {url:url.toString(),state};
  }
  async oauthComplete(id:string,code:unknown,state:unknown){
    const user=await this.account(id),config=await this.integrations.discordOAuthCredentials();
    if(user.discordMfaId||!config||typeof code!=="string"||code.length>512||!code||typeof state!=="string"||state.length>160)throw new UnauthorizedException("Invalid Discord linking request");
    const [time,nonce,tag,...rest]=state.split(".");
    if(rest.length||!time||!nonce||!tag||!/^[a-z0-9]+$/.test(time)||!/^[A-Za-z0-9_-]{32}$/.test(nonce)||!/^[A-Za-z0-9_-]{43}$/.test(tag))throw new UnauthorizedException("Invalid Discord linking state");
    const issued=parseInt(time,36);
    const expected=this.oauthStateTag(id,user.tokenVersion??0,config.clientId,time+"."+nonce);
    if(!Number.isFinite(issued)||issued>Date.now()||Date.now()-issued>300000||!timingSafeEqual(Buffer.from(tag),Buffer.from(expected)))throw new UnauthorizedException("Discord linking expired or belongs to another session");
    let discordId:string;
    try{
      const result=await fetch("https://discord.com/api/v10/oauth2/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({grant_type:"authorization_code",code,client_id:config.clientId,client_secret:config.clientSecret,redirect_uri:this.integrations.discordOAuthRedirect()}),redirect:"error",signal:AbortSignal.timeout(8000)});
      if(!result.ok)throw new Error();
      const token=await result.json() as {access_token?:string};
      if(!token.access_token)throw new Error();
      const identity=await fetch("https://discord.com/api/v10/users/@me",{headers:{Authorization:"Bearer "+token.access_token},redirect:"error",signal:AbortSignal.timeout(8000)});
      if(!identity.ok)throw new Error();
      const account=await identity.json() as {id?:string;bot?:boolean};
      if(account.bot||!account.id||!/^\d{17,20}$/.test(account.id))throw new Error();
      discordId=account.id;
    }catch{throw new ServiceUnavailableException("Discord authorization could not be verified. Start linking again.");}
    // OAuth identifies the account; the existing DM challenge still proves delivery.
    return this.setup(id,discordId,false);
  }
  private async issue(userId:string,discordId:string,purpose:Purpose,version:number){
    const botToken=await this.integrations.discordMfaToken();
    if(!botToken)throw new ServiceUnavailableException("Discord MFA bot is unavailable; contact the administrator");
    const now=new Date(),challenge=randomBytes(32).toString("base64url"),code=String(randomInt(0,100000000)).padStart(8,"0");
    const digest=this.hash(challenge);
    try {
      await this.challenges.findOneAndUpdate({userId:new Types.ObjectId(userId),purpose,$or:[{sentAt:{$lte:new Date(Date.now()-60000)}},{tokenVersion:{$ne:version}}]},{$set:{discordId,challenge:digest,otpHash:this.hash(challenge+":"+code),tokenVersion:version,sentAt:now,expiresAt:new Date(Date.now()+5*60000),attempts:0},$unset:{consumedAt:""}},{upsert:true,new:true});
    }catch(error){if((error as {code?:number}).code===11000)throw new ConflictException("Wait one minute before requesting another code");throw error;}
    try {
      const headers={Authorization:"Bot "+botToken,"Content-Type":"application/json"};
      const dm=await fetch("https://discord.com/api/v10/users/@me/channels",{method:"POST",headers,body:JSON.stringify({recipient_id:discordId}),redirect:"error",signal:AbortSignal.timeout(8000)});
      if(!dm.ok)throw new Error("DM unavailable");
      const channel=await dm.json() as {id?:string};
      if(!channel.id||!/^[0-9]{17,20}$/.test(channel.id))throw new Error("Invalid channel");
      // Render in memory; the only external destination is the verified recipient's Discord DM.
      const artwork=renderDiscordOtpCard(code);
      const form=new FormData();
      form.append("payload_json",JSON.stringify({content:"Copy your verification code: `"+code+"`",allowed_mentions:{parse:[]},attachments:[{id:0,filename:"nimbus-verification.png",description:"Nimbus secure account verification — expires in 5 minutes. Never share this code."}]}));
      form.append("files[0]",new Blob([new Uint8Array(artwork)],{type:"image/png"}),"nimbus-verification.png");
      const message=await fetch("https://discord.com/api/v10/channels/"+channel.id+"/messages",{method:"POST",headers:{Authorization:"Bot "+botToken},body:form,redirect:"error",signal:AbortSignal.timeout(15000)});
      if(!message.ok)throw new Error("DM unavailable");
    }catch{await this.challenges.updateOne({challenge:digest},{$set:{consumedAt:new Date()}});throw new ServiceUnavailableException("Unable to deliver a Discord code; verify the bot can send you a DM");}
    return {mfaRequired:true,mfaMethod:"discord",challengeId:challenge};
  }
  async verify(challenge:string,code:string,purpose:Purpose|"setup",actorId?:string){
    if(typeof challenge!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(challenge)||typeof code!=="string"||!/^[0-9]{8}$/.test(code))throw new UnauthorizedException("Invalid verification code");
    const digest=this.hash(challenge),filter={challenge:digest,purpose:{$in:purpose==="setup"?(["enable","disable"] as Purpose[]):[purpose]},expiresAt:{$gt:new Date()},attempts:{$lt:5},consumedAt:null,...(actorId?{userId:new Types.ObjectId(actorId)}:{})};
    const attempt=await this.challenges.findOneAndUpdate(filter,{$inc:{attempts:1}},{new:true});
    if(!attempt)throw new UnauthorizedException("Code expired or too many attempts");
    // Consume once with an atomic equality check, even on concurrent submissions.
    const consumed=await this.challenges.findOneAndUpdate({_id:attempt._id,challenge:digest,consumedAt:null,expiresAt:{$gt:new Date()},otpHash:this.hash(challenge+":"+code)},{$set:{consumedAt:new Date()}},{new:true});
    if(!consumed)throw new UnauthorizedException("Invalid verification code");
    const user=await this.account(consumed.userId.toString());
    if((user.tokenVersion??0)!==consumed.tokenVersion)throw new UnauthorizedException("Account session changed");
    if(purpose==="login"){
      if(user.discordMfaId!==consumed.discordId)throw new UnauthorizedException("Second factor changed");
      return user;
    }
    const update=consumed.purpose==="enable"?{$set:{discordMfaId:consumed.discordId},$inc:{tokenVersion:1}}:{$unset:{discordMfaId:""},$inc:{tokenVersion:1}};
    const changed=await this.users.updateOne({_id:user._id,tokenVersion:{$in:[consumed.tokenVersion,...(consumed.tokenVersion===0?[null]:[])]},...(consumed.purpose==="enable"?{discordMfaId:null}:{discordMfaId:consumed.discordId})},update);
    if(!changed.modifiedCount)throw new ConflictException("Account changed; sign in again");
    await this.audit.log({actorId:user._id.toString(),action:"auth.discord."+consumed.purpose,sensitive:true});
    return this.account(String(user._id));
  }
}
