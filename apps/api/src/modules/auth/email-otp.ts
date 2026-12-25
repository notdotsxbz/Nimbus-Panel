import { ConflictException, Injectable, ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import { InjectModel, Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { createHmac, randomBytes, randomInt } from "node:crypto";
import { env } from "../../config/env";
import { IntegrationsService, type EmailOtpConfig } from "../integrations/integrations.service";
import { User } from "../users/user.schema";

const emailPattern=/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
@Schema({collection:"email_otp_challenges"})
export class EmailOtpChallenge {
  @Prop({type:Types.ObjectId,required:true,unique:true}) userId!:Types.ObjectId;
  @Prop({required:true,unique:true}) challenge!:string;
  @Prop({required:true}) otpHash!:string;
  @Prop({required:true}) email!:string;
  @Prop({required:true}) tokenVersion!:number;
  @Prop({required:true}) sentAt!:Date;
  @Prop({required:true}) expiresAt!:Date;
  @Prop({default:0}) attempts!:number;
  @Prop() consumedAt?:Date;
}
export const EmailOtpChallengeSchema=SchemaFactory.createForClass(EmailOtpChallenge);
EmailOtpChallengeSchema.index({expiresAt:1},{expireAfterSeconds:0});

@Injectable()
export class EmailOtp {
  private indexReady?:Promise<void>;
  constructor(@InjectModel(User.name) private readonly users:Model<User>,
    @InjectModel(EmailOtpChallenge.name) private readonly challenges:Model<EmailOtpChallenge>,private readonly integrations:IntegrationsService){}
  private indexes(){
    return this.indexReady??=this.challenges.createIndexes().then(()=>undefined).catch(error=>{this.indexReady=undefined;throw error;});
  }
  status(){return this.integrations.emailOtpStatus();}
  private hash(value:string){return createHmac("sha256",env.integrationEncryptionKey).update("email-otp:"+value).digest("hex");}
  private async account(id:string){
    const user=await this.users.findById(id).select("+tokenVersion +discordMfaId");
    if(!user||user.suspended||user.deletedAt)throw new UnauthorizedException("Invalid account");
    return user;
  }
  private async send(config:EmailOtpConfig,email:string,subject:string,message:string,code:string,test=false){
    const key=config.apiKey,from=config.fromEmail;
    if(!key?.startsWith("re_")||!from||!emailPattern.test(from)||!emailPattern.test(email))throw new ServiceUnavailableException("Email verification is not configured correctly");
    try{
      const response=await fetch("https://api.resend.com/emails",{method:"POST",headers:{authorization:"Bearer "+key,"content-type":"application/json"},body:JSON.stringify({from:"Nimbus <"+from+">",to:[email],...(config.templateId
        ? {template:{id:config.templateId,variables:{[config.otpVariable??"OTP"]:code}},...(test?{subject:"Nimbus template test (not a valid code)"}:{})}
        : {subject,text:message})}),redirect:"error",signal:AbortSignal.timeout(10000)});
      if(!response.ok){
        const error=await response.json().catch(()=>null);
        const name=typeof error?.name==="string"&&/^[a-z_]{1,60}$/.test(error.name)?error.name:"";
        const hint=config.templateId?" Confirm the template is published in the same Resend account, its ID and string variables match, and its subject is set.":" Verify the sending domain and API key.";
        throw new ServiceUnavailableException("Resend rejected the email (HTTP "+response.status+(name?", "+name:"")+")."+hint);
      }
      const body=await response.json();
      if(typeof body?.id!=="string"||!body.id)throw new Error("Missing message ID");
      return body.id as string;
    }catch(error){
      if(error instanceof ServiceUnavailableException)throw error;
      throw new ServiceUnavailableException("Email delivery could not be confirmed. Try again later.");
    }
  }
  async test(userId:string,expected?:{templateId?:unknown;otpVariable?:unknown;fromEmail?:unknown}){
    const user=await this.account(userId);
    const config=await this.integrations.emailOtpCredentials();
    if(expected&&(expected.templateId!==(config.templateId??"")||expected.otpVariable!==(config.otpVariable??"OTP")||expected.fromEmail!==config.fromEmail))throw new ConflictException("Saved email configuration differs from this form. Save credentials and check status before testing.");
    const messageId=await this.send(config,user.email,"Nimbus email delivery test","Nimbus accepted this email delivery test. This email does not contain a verification code.","000000",true);
    return {ok:true,...await this.integrations.markEmailOtpTested(config,userId),messageId,deliveryMode:config.templateId?"template":"built-in",sentTemplateId:config.templateId??""};
  }
  // Only called after the existing primary authentication succeeded. Discord
  // MFA remains mandatory for users who have enabled it.
  async registrationChallenge(userId:string){
    const config=await this.integrations.emailOtpCredentials();
    if(!config.enabled)return null;
    const user=await this.account(userId);
    if(user.discordMfaId)throw new UnauthorizedException("Use your configured Discord verification");
    if(!user.registrationEmailOtpPending)throw new UnauthorizedException("Registration is already complete");
    if(!config.apiKey?.startsWith("re_")||!emailPattern.test(config.fromEmail))throw new ServiceUnavailableException("Email verification is enabled but not configured. Contact the administrator.");
    await this.indexes();
    const now=new Date(),challenge=randomBytes(32).toString("base64url"),code=String(randomInt(0,1000000)).padStart(6,"0");
    const digest=this.hash(challenge);
    try{
      await this.challenges.findOneAndUpdate({userId:user._id,sentAt:{$lte:new Date(Date.now()-60000)}},
        {$set:{challenge:digest,otpHash:this.hash(challenge+":"+code),email:user.email,tokenVersion:user.tokenVersion??0,sentAt:now,expiresAt:new Date(Date.now()+300000),attempts:0},$unset:{consumedAt:""}},
        {upsert:true,new:true});
    }catch(error){if((error as {code?:number}).code===11000)throw new ConflictException("Wait one minute before requesting another email code");throw error;}
    try{await this.send(config,user.email,"Your Nimbus verification code","Your Nimbus registration code is: "+code+"\n\nIt expires in 5 minutes. Never share this code. If you did not register, ignore this email.",code);}
    catch(error){await this.challenges.updateOne({challenge:digest},{$set:{consumedAt:new Date()}});throw error;}
    return {mfaRequired:true,mfaMethod:"email",challengeId:challenge};
  }
  async verify(challenge:string,code:string){
    if(!(await this.integrations.emailOtpCredentials()).enabled||typeof challenge!=="string"||!/^[A-Za-z0-9_-]{43}$/.test(challenge)||typeof code!=="string"||!/^\d{6}$/.test(code))throw new UnauthorizedException("Invalid or expired verification code");
    const digest=this.hash(challenge);
    const attempt=await this.challenges.findOneAndUpdate({challenge:digest,expiresAt:{$gt:new Date()},attempts:{$lt:5},consumedAt:null},{$inc:{attempts:1}},{new:true});
    if(!attempt)throw new UnauthorizedException("Code expired or too many attempts");
    const consumed=await this.challenges.findOneAndUpdate({_id:attempt._id,challenge:digest,consumedAt:null,expiresAt:{$gt:new Date()},otpHash:this.hash(challenge+":"+code)},{$set:{consumedAt:new Date()}},{new:true});
    if(!consumed)throw new UnauthorizedException("Invalid verification code");
    const user=await this.account(String(consumed.userId));
    if(!user.registrationEmailOtpPending||user.email!==consumed.email||(user.tokenVersion??0)!==consumed.tokenVersion||user.discordMfaId)throw new UnauthorizedException("Account authentication changed. Sign in again.");
    const result=await this.users.updateOne({_id:user._id,email:consumed.email,registrationEmailOtpPending:true,tokenVersion:consumed.tokenVersion,suspended:{$ne:true},deletedAt:null,discordMfaId:null},{$set:{registrationEmailOtpPending:false}});
    if(!result.matchedCount)throw new UnauthorizedException("Account authentication changed. Register again.");
    user.registrationEmailOtpPending=false;
    return user;
  }
}
