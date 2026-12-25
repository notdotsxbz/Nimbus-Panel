import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { BadRequestException, ConflictException, Injectable, Logger, OnModuleInit } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";
import { environmentCaptcha, verifyCaptcha, type CaptchaCredentials } from "../auth/captcha";
import { env } from "../../config/env";
import { IntegrationSetting, IntegrationSettingDocument } from "./integration.schema";

export type EmailOtpConfig = {apiKey:string;fromEmail:string;enabled:boolean;templateId?:string;otpVariable?:string;testedAt?:string};
const validResendKey=(value:string)=>/^re_[A-Za-z0-9_-]{1,250}$/.test(value);
const validResendFrom=(value:string)=>value.length<=254&&/^[a-z0-9.!#$%&'*+/=?^_~|-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(value);
type MinecraftDnsConfig = { domain: string; token: string; zoneId: string };
type MinecraftDnsState = { active: MinecraftDnsConfig | null; legacy: MinecraftDnsConfig[] };

type ServiceAccount = { type?: string; project_id?: string; client_email?: string; private_key?: string };
type FirebaseWebConfig = { apiKey: string; authDomain: string; projectId: string; appId: string; storageBucket?: string; messagingSenderId?: string; googleClientId?: string };

@Injectable()
export class IntegrationsService implements OnModuleInit {
  private readonly logger = new Logger(IntegrationsService.name);
  private firebaseApp: import("firebase-admin/app").App | null = null;

  constructor(@InjectModel(IntegrationSetting.name) private readonly settings: Model<IntegrationSettingDocument>) {}

  private key(): Buffer {
    return createHash("sha256").update(env.integrationEncryptionKey).digest();
  }

  private encrypt(value: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key(), iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return [iv.toString("hex"), cipher.getAuthTag().toString("hex"), encrypted.toString("hex")].join(":");
  }

  private decrypt(value: string): string {
    const [iv, tag, data] = value.split(":");
    const decipher = createDecipheriv("aes-256-gcm", this.key(), Buffer.from(iv, "hex"));
    decipher.setAuthTag(Buffer.from(tag, "hex"));
    return Buffer.concat([decipher.update(Buffer.from(data, "hex")), decipher.final()]).toString("utf8");
  }

  private async storedEmailOtp(){
    const row=await this.settings.findOne({key:"resend-email-otp"}).lean();
    const config:EmailOtpConfig=row?JSON.parse(this.decrypt(row.encryptedValue)):
      {apiKey:process.env.RESEND_API_KEY??"",fromEmail:process.env.RESEND_FROM_EMAIL??"",enabled:process.env.NIMBUS_EMAIL_OTP_ENABLED==="true"};
    return {row,config};
  }
  async emailOtpCredentials():Promise<EmailOtpConfig>{
    const {config}=await this.storedEmailOtp();
    return {...config,enabled:config.enabled&&process.env.NIMBUS_EMAIL_OTP_EMERGENCY_DISABLE!=="true"};
  }
  async emailOtpStatus(){
    const {row,config}=await this.storedEmailOtp();
    const emergencyDisabled=process.env.NIMBUS_EMAIL_OTP_EMERGENCY_DISABLE==="true";
    return {enabled:config.enabled&&!emergencyDisabled,storedEnabled:config.enabled,configured:validResendKey(config.apiKey)&&validResendFrom(config.fromEmail),
      keyConfigured:validResendKey(config.apiKey),fromEmail:config.fromEmail,templateId:config.templateId??"",otpVariable:config.otpVariable??"OTP", testedAt:config.testedAt??null,
      source:row?"settings":config.apiKey||config.fromEmail?"environment":"none",emergencyDisabled};
  }
  private async writeEmailOtp(row:{encryptedValue:string}|null,config:EmailOtpConfig,actorId:string){
    try{
      const result=await this.settings.updateOne({key:"resend-email-otp",encryptedValue:row?row.encryptedValue:{$exists:false}},
        {$set:{encryptedValue:this.encrypt(JSON.stringify(config)),updatedBy:actorId,connectedAt:new Date()}},{upsert:!row});
      if(!result.matchedCount&&!result.upsertedCount)throw new ConflictException("Email settings changed. Reload and try again.");
    }catch(error){if((error as {code?:number}).code===11000)throw new ConflictException("Email settings changed. Reload and try again.");throw error;}
  }
  async saveEmailOtp(dto:{apiKey?:unknown;fromEmail?:unknown;templateId?:unknown;otpVariable?:unknown;enabled?:unknown},actorId:string){
    if(!dto||typeof dto!=="object")throw new BadRequestException("Invalid email settings");
    const {row,config:previous}=await this.storedEmailOtp();
    if(dto.enabled!==undefined&&typeof dto.enabled!=="boolean")throw new BadRequestException("Choose whether email OTP is enabled");
    if(dto.apiKey!==undefined&&typeof dto.apiKey!=="string")throw new BadRequestException("Invalid Resend key");
    if(dto.fromEmail!==undefined&&typeof dto.fromEmail!=="string")throw new BadRequestException("Invalid sender email");
    const apiKey=typeof dto.apiKey==="string"&&dto.apiKey.trim()?dto.apiKey.trim():previous.apiKey;
    const fromEmail=typeof dto.fromEmail==="string"?dto.fromEmail.trim():previous.fromEmail;
    if(dto.templateId!==undefined&&(typeof dto.templateId!=="string"||!/^[-A-Za-z0-9_]{0,128}$/.test(dto.templateId.trim())))throw new BadRequestException("Invalid Resend template ID or alias");
    if(dto.otpVariable!==undefined&&(typeof dto.otpVariable!=="string"||!/^[A-Za-z][A-Za-z0-9_]{0,49}$/.test(dto.otpVariable.trim())))throw new BadRequestException("Invalid OTP template variable name");
    const templateId=typeof dto.templateId==="string"?dto.templateId.trim():previous.templateId??"";
    const otpVariable=typeof dto.otpVariable==="string"?dto.otpVariable.trim():previous.otpVariable??"OTP";
    const changed=apiKey!==previous.apiKey||fromEmail!==previous.fromEmail||templateId!==(previous.templateId??"")||otpVariable!==(previous.otpVariable??"OTP");
    const enabled=typeof dto.enabled==="boolean"?dto.enabled:previous.enabled;
    if(changed&&previous.enabled&&enabled)throw new BadRequestException("Disable email OTP before replacing its credentials");
    if((changed||enabled)&&(!validResendKey(apiKey)||!validResendFrom(fromEmail)))throw new BadRequestException("Enter a valid Resend sending key and verified sender email");
    const testedAt=changed?undefined:previous.testedAt;
    if(enabled&&process.env.NIMBUS_EMAIL_OTP_EMERGENCY_DISABLE==="true")throw new BadRequestException("Remove the VPS emergency-disable flag before enabling email OTP");
    if(enabled&&!previous.enabled&&!testedAt)throw new BadRequestException("Send a successful test email before enabling email OTP");
    await this.writeEmailOtp(row,{apiKey,fromEmail,enabled,templateId,otpVariable,testedAt},actorId);
    return this.emailOtpStatus();
  }
  async markEmailOtpTested(snapshot:EmailOtpConfig,actorId:string){
    const {row,config}=await this.storedEmailOtp();
    if(config.apiKey!==snapshot.apiKey||config.fromEmail!==snapshot.fromEmail||(config.templateId??"")!==(snapshot.templateId??"")||(config.otpVariable??"OTP")!==(snapshot.otpVariable??"OTP"))throw new ConflictException("Email settings changed. Test the current settings again.");
    await this.writeEmailOtp(row,{...config,testedAt:new Date().toISOString()},actorId);
    return this.emailOtpStatus();
  }

  async openRouterKey():Promise<string|null>{
    const row=await this.settings.findOne({key:"openrouter-free"}).lean();
    return row?this.decrypt(row.encryptedValue):null;
  }
  async saveOpenRouterKey(value:unknown,actorId:string){
    if(typeof value!=="string"||value.length>300||value!==value.trim())throw new BadRequestException("Invalid OpenRouter key");
    if(!value){await this.settings.deleteOne({key:"openrouter-free"});return;}
    if(!/^sk-or-[A-Za-z0-9_-]+$/.test(value))throw new BadRequestException("Enter a valid OpenRouter API key");
    const result=await fetch("https://openrouter.ai/api/v1/key",{headers:{authorization:"Bearer "+value},signal:AbortSignal.timeout(8000),redirect:"error"}).catch(()=>null);
    if(!result?.ok)throw new BadRequestException("OpenRouter could not validate this API key");
    await this.settings.updateOne({key:"openrouter-free"},{$set:{encryptedValue:this.encrypt(value),updatedBy:actorId,connectedAt:new Date()}},{upsert:true});
  }

  // Backend-only credential storage. Never expose decrypted values in controllers.
  async readProxmoxSettings() {
    const row = await this.settings.findOne({ key: "proxmox-provider" }).lean();
    return row ? JSON.parse(this.decrypt(row.encryptedValue)) as { origin: string; node: string; token: string; ca: string; templates: number[] } : null;
  }

  async saveProxmoxSettings(value: { origin: string; node: string; token: string; ca: string; templates: number[] }, actorId: string) {
    const previous = await this.settings.findOne({ key: "proxmox-provider" }).lean();
    if (previous) {
      const old = JSON.parse(this.decrypt(previous.encryptedValue));
      if (old.origin !== value.origin || old.node !== value.node) throw new ConflictException("Provider identity is fixed; migrate existing VM assignments before changing nodes");
    }
    try {
      const result = await this.settings.updateOne(
        { key: "proxmox-provider", ...(previous ? { encryptedValue: previous.encryptedValue } : { encryptedValue: { $exists: false } }) },
        { $set: { encryptedValue: this.encrypt(JSON.stringify(value)), connectedAt: new Date(), updatedBy: actorId } },
        { upsert: !previous }
      );
      if (!result.modifiedCount && !result.upsertedCount) throw new ConflictException("Provider settings changed; reload and retry");
    } catch (e) { if ((e as {code?:number}).code === 11000) throw new ConflictException("Provider settings changed; reload and retry"); throw e; }
  }

  // Saved settings override the legacy environment values, including an explicit disable.
  private async storedCaptcha() {
    const row = await this.settings.findOne({key:"turnstile-captcha"}).lean();
    const credentials = row ? JSON.parse(this.decrypt(row.encryptedValue)) as CaptchaCredentials : environmentCaptcha();
    return { row, credentials };
  }

  async captchaCredentials(): Promise<CaptchaCredentials> {
    const { credentials } = await this.storedCaptcha();
    return process.env.TURNSTILE_EMERGENCY_DISABLE === "true" ? {...credentials, enabled:false} : credentials;
  }

  async captchaStatus() {
    const { row, credentials } = await this.storedCaptcha();
    const emergencyDisabled = process.env.TURNSTILE_EMERGENCY_DISABLE === "true";
    return { enabled: credentials.enabled && !emergencyDisabled, configured: !!(credentials.siteKey && credentials.secret), siteKey: credentials.siteKey, source: row ? "settings" : credentials.siteKey || credentials.secret ? "environment" : "none", emergencyDisabled };
  }

  async saveCaptcha(dto: { enabled?: boolean; siteKey?: string; secretKey?: string; testToken?: string }, actorId: string) {
    if ((await this.settings.db.collection<{_id:string;enabled:boolean}>("platform_settings").findOne({_id:"under-attack"}))?.enabled) throw new ConflictException("Disable Under Attack Mode before changing security credentials.");
    if (typeof dto?.enabled !== "boolean") throw new BadRequestException("Choose whether CAPTCHA is enabled");
    const { row, credentials: previous } = await this.storedCaptcha();
    // Blank fields retain the stored values; keys are never returned by the status API.
    const readKey = (value: unknown, fallback: string) => {
      if (value === undefined || value === "") return fallback;
      if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(value.trim())) throw new BadRequestException("Invalid Turnstile key format");
      return value.trim();
    };
    const siteKey = readKey(dto.siteKey, previous.siteKey);
    const secret = readKey(dto.secretKey, previous.secret);
    if (dto.enabled) {
      if (process.env.TURNSTILE_EMERGENCY_DISABLE === "true") throw new BadRequestException("Remove the server emergency-disable flag before enabling CAPTCHA");
      if (!siteKey || !secret) throw new BadRequestException("Enter both the Turnstile site key and secret key");
      // Test the actual widget on the panel hostname before activating it for every login.
      await verifyCaptcha(dto.testToken, "captcha-settings", fetch, { enabled:true, siteKey, secret });
    } else if ((dto.siteKey || dto.secretKey) && (!siteKey || !secret)) {
      throw new BadRequestException("Enter both the Turnstile site key and secret key");
    }
    try {
      const result = await this.settings.updateOne(
        { key:"turnstile-captcha", ...(row ? {encryptedValue:row.encryptedValue} : {encryptedValue:{$exists:false}}) },
        {$set:{encryptedValue:this.encrypt(JSON.stringify({enabled:dto.enabled,siteKey,secret})),updatedBy:actorId,connectedAt:new Date()}},
        {upsert:!row},
      );
      if (!result.modifiedCount && !result.upsertedCount) throw new ConflictException("CAPTCHA settings changed; reload and retry");
    } catch(e) { if ((e as {code?:number}).code === 11000) throw new ConflictException("CAPTCHA settings changed; reload and retry"); throw e; }
    return this.captchaStatus();
  }

  async modrinthToken() {
    const row = await this.settings.findOne({key:"modrinth"}).lean();
    return row ? this.decrypt(row.encryptedValue) : undefined;
  }

  async modrinthStatus() { return { configured: !!(await this.settings.exists({key:"modrinth"})) }; }

  async saveModrinthToken(token: string, actorId: string) {
    if (typeof token !== "string" || token.length > 512 || /[\r\n]/.test(token)) throw new BadRequestException("Invalid Modrinth token");
    if (!token.trim()) { await this.settings.deleteOne({key:"modrinth"}); return this.modrinthStatus(); }
    const response = await fetch("https://api.modrinth.com/v2/user", { headers: { Authorization: token.trim(), "User-Agent":"Nimbus-Panel/1.0 (https://github.com/notdotsxbz/Nimbus-Panel)" }, redirect:"error", signal:AbortSignal.timeout(10000) });
    if (!response.ok) throw new BadRequestException("Modrinth rejected the token");
    await this.settings.updateOne({key:"modrinth"}, {$set:{encryptedValue:this.encrypt(token.trim()), updatedBy:actorId,connectedAt:new Date()}},{upsert:true});
    return this.modrinthStatus();
  }

  async discordBridgeToken(): Promise<string | null> {
    const row = await this.settings.findOne({ key: "discord-bridge-token" }).lean();
    if (row) return this.decrypt(row.encryptedValue);
    const legacy = process.env.PANEL_BRIDGE_TOKEN ?? "";
    return legacy.length >= 32 ? legacy : null;
  }

  async discordBridgeStatus() {
    const row = await this.settings.findOne({ key: "discord-bridge-token" }).select("connectedAt").lean();
    const legacyConfigured = (process.env.PANEL_BRIDGE_TOKEN ?? "").length >= 32;
    return { configured: Boolean(row || legacyConfigured), source: row ? "admin-settings" : legacyConfigured ? "environment" : "none", connectedAt: row?.connectedAt ?? null };
  }

  async saveDiscordBridgeToken(value: unknown, actorId: string) {
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{32,256}$/.test(value.trim())) {
      throw new BadRequestException("Enter the same bridge secret used by the Discord bot (at least 32 URL-safe characters)");
    }
    const token = value.trim();
    await this.settings.findOneAndUpdate(
      { key: "discord-bridge-token" },
      { $set: { encryptedValue: this.encrypt(token), connectedAt: new Date(), updatedBy: actorId } },
      { upsert: true, new: true },
    );
    return this.discordBridgeStatus();
  }

  discordOAuthRedirect(){return new URL("/account?discord_mfa=1",env.webUrl).toString();}
  async discordOAuthCredentials():Promise<{clientId:string;clientSecret:string}|null>{
    const row=await this.settings.findOne({key:"discord-mfa-oauth"}).lean();
    if(row)return JSON.parse(this.decrypt(row.encryptedValue));
    const clientId=process.env.DISCORD_OAUTH_CLIENT_ID,clientSecret=process.env.DISCORD_OAUTH_CLIENT_SECRET;
    return clientId&&clientSecret?{clientId,clientSecret}:null;
  }
  async discordOAuthStatus(){
    const config=await this.discordOAuthCredentials();
    return {configured:!!config,clientId:config?.clientId??"",redirectUri:this.discordOAuthRedirect()};
  }
  async saveDiscordOAuth(dto:{clientId?:unknown;clientSecret?:unknown},actorId:string){
    if(typeof dto?.clientId!=="string"||!/^\d{17,20}$/.test(dto.clientId)||typeof dto.clientSecret!=="string"||!/^[-A-Za-z0-9_]{10,256}$/.test(dto.clientSecret))throw new BadRequestException("Enter the Discord application ID and OAuth2 client secret");
    await this.settings.updateOne({key:"discord-mfa-oauth"},{$set:{encryptedValue:this.encrypt(JSON.stringify({clientId:dto.clientId,clientSecret:dto.clientSecret})),updatedBy:actorId,connectedAt:new Date()}},{upsert:true});
    return this.discordOAuthStatus();
  }

  async discordMfaToken() {
    const row = await this.settings.findOne({ key: "discord-mfa-bot" }).lean();
    return row ? this.decrypt(row.encryptedValue) : process.env.DISCORD_MFA_BOT_TOKEN;
  }

  async discordMfaStatus() {
    const row = await this.settings.findOne({ key: "discord-mfa-bot" }).select("projectId connectedAt").lean();
    return { connected: Boolean(row || process.env.DISCORD_MFA_BOT_TOKEN), botId: row?.projectId ?? null, connectedAt: row?.connectedAt ?? null };
  }

  private async discordBotId(token: string) {
    try {
      const response = await fetch("https://discord.com/api/v10/users/@me", { headers: { Authorization: "Bot " + token }, redirect: "error", signal: AbortSignal.timeout(8000) });
      const bot = response.ok ? await response.json() as { id?: string; bot?: boolean } : null;
      if (bot?.bot !== true || !bot.id || !/^[0-9]{17,20}$/.test(bot.id)) throw new Error();
      return bot.id;
    } catch { throw new BadRequestException("Discord bot token could not be verified"); }
  }

  async connectDiscordMfa(token: string, actorId: string) {
    if (typeof token !== "string" || !/^[A-Za-z0-9_.-]{20,256}$/.test(token)) throw new BadRequestException("Enter a valid Discord bot token");
    const botId = await this.discordBotId(token);
    const previous = await this.settings.findOne({ key: "discord-mfa-bot" }).lean();
    const currentId = previous?.projectId ?? (process.env.DISCORD_MFA_BOT_TOKEN ? await this.discordBotId(process.env.DISCORD_MFA_BOT_TOKEN) : null);
    if (currentId && currentId !== botId) throw new ConflictException("Use the existing bot identity to avoid locking enrolled users out");
    try {
      const result = await this.settings.updateOne(
        { key: "discord-mfa-bot", ...(previous ? { encryptedValue: previous.encryptedValue } : { encryptedValue: { $exists: false } }) },
        { $set: { encryptedValue: this.encrypt(token), projectId: botId, connectedAt: new Date(), updatedBy: actorId } },
        { upsert: !previous }
      );
      if (!result.modifiedCount && !result.upsertedCount) throw new ConflictException("Bot settings changed; reload and retry");
    } catch (e) { if ((e as {code?:number}).code === 11000) throw new ConflictException("Bot settings changed; reload and retry"); throw e; }
    return this.discordMfaStatus();
  }

  async onModuleInit(): Promise<void> {
    const saved = await this.settings.findOne({ key: "firebase-service-account" });
    if (saved) {
      try {
        await this.initialize(JSON.parse(this.decrypt(saved.encryptedValue)) as ServiceAccount);
        this.logger.log("Stored Firebase integration restored");
      } catch (error) {
        this.logger.error("Could not restore saved Firebase integration", (error as Error).message);
      }
    }
  }

  private async initialize(account: ServiceAccount): Promise<void> {
    if (!account.project_id || !account.client_email || !account.private_key || account.type !== "service_account") {
      throw new BadRequestException("Invalid service account JSON. Check that it is a service account key.");
    }
    const appSdk = await import("firebase-admin/app");
    const credential = appSdk.cert(account as never);
    // Verify credentials before saving them.
    await credential.getAccessToken();
    if (this.firebaseApp) await appSdk.deleteApp(this.firebaseApp).catch(() => undefined);
    this.firebaseApp = appSdk.initializeApp(
      { credential, projectId: account.project_id },
      "nimbus-configured-firebase",
    );
  }

  async firebaseStatus() {
    const saved = await this.settings.findOne({ key: "firebase-service-account" }).select("projectId connectedAt").lean();
    const web = await this.settings.findOne({ key: "firebase-web-config" }).select("projectId").lean();
    return { connected: Boolean(this.firebaseApp && saved), projectId: saved?.projectId ?? null, webConfigured: Boolean(web), connectedAt: saved?.connectedAt ?? null };
  }

  async publicFirebaseConfig(): Promise<FirebaseWebConfig> {
    const saved = await this.settings.findOne({ key: "firebase-web-config" });
    if (!saved) throw new BadRequestException("Firebase web configuration is not connected");
    return JSON.parse(this.decrypt(saved.encryptedValue)) as FirebaseWebConfig;
  }

  async verifyIdToken(idToken: string): Promise<{ uid: string; email?: string; name?: string }> {
    if (!this.firebaseApp) throw new BadRequestException("Firebase Admin is not configured");
    const auth = await import("firebase-admin/auth");
    const decoded = await auth.getAuth(this.firebaseApp).verifyIdToken(idToken, true);
    return { uid: decoded.uid, email: decoded.email, name: decoded.name };
  }

  async createFirebaseAuthUser(email: string, password: string, displayName?: string) {
    if (!this.firebaseApp) throw new BadRequestException("Connect Firebase in Settings first");
    if (!email || !/^\S+@\S+\.\S+$/.test(email) || password.length < 8) {
      throw new BadRequestException("A valid email and password of at least 8 characters are required");
    }
    const auth = await import("firebase-admin/auth");
    const user = await auth.getAuth(this.firebaseApp).createUser({ email: email.toLowerCase().trim(), password, displayName, emailVerified: false, disabled: false });
    return { uid: user.uid, email: user.email };
  }

  async changeOwnFirebasePassword(uid:string,email:string,current:string,next:string){
    const config=await this.publicFirebaseConfig();
    let response:Response;try{response=await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key="+encodeURIComponent(config.apiKey),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({email,password:current,returnSecureToken:true}),signal:AbortSignal.timeout(10000),redirect:"error"});}catch{throw new BadRequestException("Password verification unavailable");}
    const result=await response.json() as {idToken?:string};
    if(!response.ok||!result.idToken||(await this.verifyIdToken(result.idToken)).uid!==uid)throw new BadRequestException("Current password is incorrect");
    await this.updateFirebaseAuthUserPassword(uid,next);
    if(this.firebaseApp){const auth=await import("firebase-admin/auth");await auth.getAuth(this.firebaseApp).revokeRefreshTokens(uid);}
  }

  async updateFirebaseAuthUserPassword(uid: string, password: string) {
    if (!this.firebaseApp) throw new BadRequestException("Connect Firebase in Settings first");
    if (password.length < 8) throw new BadRequestException("Password must be at least 8 characters");
    const auth = await import("firebase-admin/auth");
    await auth.getAuth(this.firebaseApp).updateUser(uid, { password });
  }

  async deleteFirebaseAuthUser(uid: string) {
    if (!this.firebaseApp) return;
    const auth = await import("firebase-admin/auth");
    await auth.getAuth(this.firebaseApp).deleteUser(uid).catch(() => undefined);
  }

  async connectFirebase(raw: string, actorId: string, webConfig?: FirebaseWebConfig) {
    if (typeof raw !== "string" || raw.length > 64_000) throw new BadRequestException("Service account JSON is required (maximum 64 KB).");
    let account: ServiceAccount;
    try { account = JSON.parse(raw) as ServiceAccount; }
    catch { throw new BadRequestException("The supplied credentials are not valid JSON."); }
    await this.initialize(account);
    const encryptedValue = this.encrypt(JSON.stringify(account));
    if (webConfig) {
      if (!webConfig.apiKey || !webConfig.authDomain || !webConfig.projectId || !webConfig.appId || webConfig.projectId !== account.project_id) {
        throw new BadRequestException("Firebase Web App settings must be complete and match the service-account project");
      }
      await this.settings.findOneAndUpdate(
        { key: "firebase-web-config" },
        { $set: { encryptedValue: this.encrypt(JSON.stringify(webConfig)), projectId: webConfig.projectId, connectedAt: new Date(), updatedBy: actorId } },
        { upsert: true, new: true },
      );
    }
    await this.settings.findOneAndUpdate(
      { key: "firebase-service-account" },
      { $set: { encryptedValue, projectId: account.project_id, connectedAt: new Date(), updatedBy: actorId } },
      { upsert: true, new: true },
    );
    return { connected: true, projectId: account.project_id };
  }

  async cloudflareStatus() {
    const saved = await this.settings.findOne({ key: "cloudflare" }).select("projectId connectedAt").lean();
    return { connected: Boolean(saved), zoneId: saved?.projectId ?? null, connectedAt: saved?.connectedAt ?? null };
  }

  async connectCloudflare(token: string, zoneId: string, actorId: string) {
    const protection = await this.settings.db.collection<{_id:string;enabled:boolean}>("platform_settings").findOne({_id:"under-attack"});
    if (protection?.enabled && zoneId !== ((await this.cloudflareCredentials())?.zoneId ?? env.cloudflareZoneId)) throw new ConflictException("Disable Under Attack Mode before changing the Cloudflare zone. You can rotate the token for the existing zone.");
    if (!token || !zoneId || token.length > 4096 || zoneId.length > 128) throw new BadRequestException("Cloudflare API token and Zone ID are required");
    const response = await fetch("https://api.cloudflare.com/client/v4/zones/" + encodeURIComponent(zoneId), {
      headers: { authorization: "Bearer " + token },
    });
    const result = await response.json() as { success?: boolean; result?: { id?: string; name?: string }; errors?: Array<{ message?: string }> };
    if (!response.ok || !result.success || result.result?.id !== zoneId) throw new BadRequestException(result.errors?.[0]?.message ?? "Cloudflare token could not access this Zone");
    await this.settings.findOneAndUpdate(
      { key: "cloudflare" },
      { $set: { encryptedValue: this.encrypt(JSON.stringify({ token, zoneId })), projectId: zoneId, connectedAt: new Date(), updatedBy: actorId } },
      { upsert: true, new: true },
    );
    return { connected: true, zoneId, zoneName: result.result.name ?? null };
  }

  async cloudflareCredentials(): Promise<{ token: string; zoneId: string } | null> {
    const saved = await this.settings.findOne({ key: "cloudflare" });
    if (!saved) return null;
    return JSON.parse(this.decrypt(saved.encryptedValue)) as { token: string; zoneId: string };
  }

  /** The encrypted record retains former zones so live addresses remain managed. */
  private async minecraftDnsState() {
    const row = await this.settings.findOne({ key: "minecraft-dns" }).lean();
    const value = row ? JSON.parse(this.decrypt(row.encryptedValue)) : null;
    const state: MinecraftDnsState = value && "active" in value ? value : { active: value, legacy: [] };
    return { row, state };
  }

  async minecraftDnsCredentials(): Promise<MinecraftDnsConfig | null> {
    return (await this.minecraftDnsState()).state.active;
  }

  /** Resolve the original zone by the exact managed address suffix and, for aliases, zone ID. */
  async minecraftDnsCredentialsFor(hostname: string, zoneId?: string): Promise<MinecraftDnsConfig | null> {
    const { state } = await this.minecraftDnsState();
    const suffix = hostname.toLowerCase().slice(hostname.indexOf(".") + 1);
    return [state.active, ...state.legacy].find(c => c && c.domain === suffix && (!zoneId || zoneId === c.zoneId)) ?? null;
  }

  private async dnsReferences() {
    const db = this.settings.db;
    const [customAddresses, managedAllocations] = await Promise.all([
      db.collection("minecraft_aliases").countDocuments({}),
      db.collection("allocations").countDocuments({managedDns:true}),
    ]);
    return {customAddresses, managedAllocations};
  }

  async minecraftDnsStatus() {
    const { state } = await this.minecraftDnsState();
    const config = state.active;
    return { configured: !!config, domain: config?.domain ?? null, zoneId: config?.zoneId ?? null,
      legacy: state.legacy.map(({domain,zoneId})=>({domain,zoneId})), ...await this.dnsReferences() };
  }

  private async verifyMinecraftDns(dto: { domain: string; zoneId: string; apiToken: string }): Promise<MinecraftDnsConfig> {
    const domain = typeof dto?.domain === "string" ? dto.domain.toLowerCase().trim().replace(/\.$/, "") : "";
    const zoneId = typeof dto?.zoneId === "string" ? dto.zoneId.trim().toLowerCase() : "";
    const token = typeof dto?.apiToken === "string" ? dto.apiToken.trim() : "";
    // Leave space for generated node labels and Minecraft SRV prefixes.
    if (domain.length > 210 || !domain.includes(".") || !domain.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) || !/^[a-f0-9]{32}$/i.test(zoneId) || !token || token.length > 4096)
      throw new BadRequestException("Enter your managed DNS domain, Cloudflare Zone ID and scoped API token");
    const base = "https://api.cloudflare.com/client/v4/zones/" + encodeURIComponent(zoneId);
    const call = async (path:string, method="GET", body?:unknown) => {
      try {
        const response = await fetch(base+path,{method,headers:{authorization:"Bearer "+token,"content-type":"application/json"},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(10000)});
        const result = await response.json();
        if (!response.ok || !result.success) throw Error("rejected");
        return result.result;
      } catch { throw new BadRequestException("Cloudflare rejected the DNS validation. Confirm Zone Read and DNS Read/Edit permissions and retry."); }
    };
    const zone = await call("");
    const zoneName = zone?.name?.toLowerCase();
    if (zone?.id !== zoneId || !zoneName || !(domain === zoneName || domain.endsWith("." + zoneName)))
      throw new BadRequestException("The Cloudflare token/zone does not manage the selected suffix");
    // A unique temporary TXT validates actual write permission, not just DNS read.
    const nonce = randomBytes(12).toString("hex");
    const name = "_nimbus-check-"+nonce+"."+domain;
    const comment = "nimbus-validation:"+nonce;
    const query = "?name.exact="+encodeURIComponent(name)+"&per_page=100";
    const existing = await call("/dns_records"+query);
    if (!Array.isArray(existing) || existing.length) throw new ConflictException("DNS validation name already exists; retry");
    let writeError:unknown;
    try {
      const record = await call("/dns_records","POST",{type:"TXT",name,content:nonce,ttl:60,comment});
      if (!record?.id || record.name!==name || record.type!=="TXT" || record.comment!==comment) throw new BadRequestException("DNS write could not be verified");
    } catch(error) { writeError=error; }
    // Recover from an ambiguous POST, and never delete an unrelated record.
    const records = await call("/dns_records"+query);
    if(!Array.isArray(records))throw new BadRequestException("DNS validation cleanup could not be confirmed");
    const owned = records.filter(r=>r.name===name && r.type==="TXT" && r.comment===comment && typeof r.id==="string");
    for(const record of owned) await call("/dns_records/"+encodeURIComponent(record.id),"DELETE");
    if(writeError)throw writeError;
    if(owned.length!==1)throw new BadRequestException("DNS write verification failed; retry");
    return { domain, zoneId, token };
  }

  async validateMinecraftDns(dto: { domain: string; zoneId: string; apiToken: string }) {
    const {domain,zoneId}=await this.verifyMinecraftDns(dto);
    return {valid:true,domain,zoneId};
  }

  private async storeMinecraftDns(row: Awaited<ReturnType<IntegrationsService["minecraftDnsState"]>>["row"], state: MinecraftDnsState, actorId:string) {
    try {
      const result = await this.settings.updateOne(
        {key:"minecraft-dns",...(row?{encryptedValue:row.encryptedValue}:{encryptedValue:{$exists:false}})},
        {$set:{encryptedValue:this.encrypt(JSON.stringify(state)),projectId:state.active?.zoneId??"",connectedAt:new Date(),updatedBy:actorId}},
        {upsert:!row},
      );
      if(!result.modifiedCount && !result.upsertedCount)throw new ConflictException("Managed DNS settings changed; reload and retry");
    }catch(error){if((error as {code?:number}).code===11000)throw new ConflictException("Managed DNS settings changed; reload and retry");throw error;}
  }

  async saveMinecraftDns(dto: { domain: string; zoneId: string; apiToken: string; preserveExisting?:boolean }, actorId: string) {
    const {row,state}=await this.minecraftDnsState();
    const next=await this.verifyMinecraftDns(dto);
    const configs=[...(state.active?[state.active]:[]),...state.legacy];
    const changing=!!state.active && (state.active.domain!==next.domain || state.active.zoneId!==next.zoneId);
    if(changing && dto.preserveExisting!==true)throw new ConflictException("Confirm the migration: existing addresses stay on their original DNS zone");
    // An identical suffix moved to a different Cloudflare zone is ambiguous for old allocation rows.
    // Block it while resources exist; a different suffix may migrate immediately.
    if(configs.some(c=>c.domain===next.domain && c.zoneId!==next.zoneId)){
      const refs=await this.dnsReferences();
      if(refs.customAddresses || refs.managedAllocations)throw new ConflictException("This suffix belongs to a previous zone. Remove all managed addresses and allocations first, or choose a different suffix.");
    }
    // All credentials for the same zone can use its newly validated token.
    const legacy=configs.filter(c=>!(c.domain===next.domain && c.zoneId===next.zoneId))
      .map(c=>c.zoneId===next.zoneId?{...c,token:next.token}:c);
    if(legacy.length>30)throw new ConflictException("Too many previous DNS configurations; contact the administrator");
    await this.storeMinecraftDns(row,{active:next,legacy},actorId);
    return this.minecraftDnsStatus();
  }

  async rotateLegacyMinecraftDns(dto:{domain:string;zoneId:string;apiToken:string}, actorId:string) {
    const {row,state}=await this.minecraftDnsState();
    const next=await this.verifyMinecraftDns(dto);
    if(!state.legacy.some(c=>c.domain===next.domain && c.zoneId===next.zoneId))throw new BadRequestException("Previous DNS configuration not found");
    const update=(c:MinecraftDnsConfig)=>c.zoneId===next.zoneId?{...c,token:next.token}:c;
    await this.storeMinecraftDns(row,{active:state.active?update(state.active):null,legacy:state.legacy.map(update)},actorId);
    return this.minecraftDnsStatus();
  }

  async resetMinecraftDns(actorId:string) {
    const {row,state}=await this.minecraftDnsState();
    const refs=await this.dnsReferences();
    if(refs.customAddresses || refs.managedAllocations)throw new ConflictException("Remove custom addresses and managed allocations before resetting DNS");
    if(row && state.active){
      // Keep encrypted prior credentials to recover in-flight DNS work safely.
      await this.storeMinecraftDns(row,{active:null,legacy:[state.active,...state.legacy]},actorId);
    }
    return this.minecraftDnsStatus();
  }

  async googleDriveStatus() {
    const [saved, config] = await Promise.all([
      this.settings.findOne({ key: "google-drive" }).select("connectedAt").lean(),
      this.settings.findOne({ key: "google-oauth-config" }).select("_id").lean(),
    ]);
    if (!saved || !config) return { connected: false, connectedAt: null };
    try {
      await this.googleDriveAccessToken();
      return { connected: true, connectedAt: saved.connectedAt ?? null };
    } catch {
      return { connected: false, connectedAt: saved.connectedAt ?? null, reconnectRequired: true };
    }
  }

  async beginGoogleDriveConnect(clientId: string, clientSecret: string, actorId: string, origin?: string) {
    if (!clientId || !clientSecret || clientId.length > 512 || clientSecret.length > 1024) {
      throw new BadRequestException("Google OAuth Client ID and Client Secret are required");
    }
    let panelOrigin: URL;
    try { panelOrigin = new URL(origin || env.webUrl); }
    catch { throw new BadRequestException("Could not determine the panel URL for Google OAuth"); }
    if (panelOrigin.protocol !== "https:" && !(panelOrigin.protocol === "http:" && ["localhost", "127.0.0.1"].includes(panelOrigin.hostname))) {
      throw new BadRequestException("Google Drive OAuth must use the HTTPS panel domain");
    }
    if (panelOrigin.pathname !== "/" || panelOrigin.search || panelOrigin.hash || panelOrigin.username || panelOrigin.password) {
      throw new BadRequestException("Invalid panel origin for Google OAuth");
    }
    const redirectUri = panelOrigin.origin + "/admin/settings";
    await this.settings.findOneAndUpdate(
      { key: "google-oauth-config" },
      { $set: { encryptedValue: this.encrypt(JSON.stringify({ clientId, clientSecret })), connectedAt: new Date(), updatedBy: actorId } },
      { upsert: true, new: true },
    );
    const state = randomBytes(24).toString("hex");
    await this.settings.create({ key: "google-oauth-state:" + state, encryptedValue: this.encrypt(JSON.stringify({ actorId, redirectUri })), connectedAt: new Date() });
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "https://www.googleapis.com/auth/drive.file",
      access_type: "offline",
      prompt: "consent",
      state,
    });
    return { url: "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString() };
  }

  async exchangeGoogleDriveCode(code: string, state: string) {
    if (!code || !state || !/^[a-f0-9]{48}$/.test(state)) throw new BadRequestException("Invalid Google OAuth callback");
    const pendingKey = "google-oauth-state:" + state;
    const pending = await this.settings.findOne({ key: pendingKey });
    if (!pending || !pending.connectedAt || Date.now() - pending.connectedAt.getTime() > 10 * 60 * 1000) {
      throw new BadRequestException("Google connection request expired. Start again from Settings.");
    }
    await this.settings.deleteOne({ key: pendingKey });
    const configDoc = await this.settings.findOne({ key: "google-oauth-config" });
    if (!configDoc) throw new BadRequestException("Google OAuth settings are missing");
    const config = JSON.parse(this.decrypt(configDoc.encryptedValue)) as { clientId: string; clientSecret: string };
    const pendingData = JSON.parse(this.decrypt(pending.encryptedValue)) as { actorId: string; redirectUri: string };
    const body = new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: pendingData.redirectUri,
    });
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    const tokens = await response.json() as { refresh_token?: string; access_token?: string; error_description?: string; error?: string };
    if (!response.ok) {
      throw new BadRequestException(tokens.error_description ?? tokens.error ?? "Google rejected the OAuth authorization code");
    }
    const previous = await this.settings.findOne({ key: "google-drive" });
    const previousToken = previous ? (JSON.parse(this.decrypt(previous.encryptedValue)) as { refreshToken?: string }).refreshToken : undefined;
    const refreshToken = tokens.refresh_token ?? previousToken;
    if (!refreshToken) {
      throw new BadRequestException("Google did not provide a refresh token. Remove Nimbus from your Google Account connections, then reconnect and approve Drive access.");
    }
    await this.settings.findOneAndUpdate(
      { key: "google-drive" },
      { $set: { encryptedValue: this.encrypt(JSON.stringify({ refreshToken })), connectedAt: new Date(), updatedBy: "google-oauth" } },
      { upsert: true, new: true },
    );
    return { connected: true };
  }

  async googleDriveAccessToken(): Promise<string> {
    const [tokenDoc, configDoc] = await Promise.all([
      this.settings.findOne({ key: "google-drive" }),
      this.settings.findOne({ key: "google-oauth-config" }),
    ]);
    if (!tokenDoc || !configDoc) throw new BadRequestException("Connect Google Drive in Settings first");
    const token = JSON.parse(this.decrypt(tokenDoc.encryptedValue)) as { refreshToken: string };
    const config = JSON.parse(this.decrypt(configDoc.encryptedValue)) as { clientId: string; clientSecret: string };
    const body = new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: token.refreshToken,
      grant_type: "refresh_token",
    });
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    const result = await response.json() as { access_token?: string; error_description?: string; error?: string };
    if (!response.ok || !result.access_token) throw new BadRequestException(result.error_description ?? result.error ?? "Could not refresh Google Drive access. Reconnect Google Drive in Settings.");
    return result.access_token;
  }


  /** Customer Drive connections use the panel's OAuth application, never the admin refresh token. */
  async customerGoogleDriveStatus(userId: string) {
    const doc = await this.settings.findOne({ key: "customer-google-drive:" + userId }).select("connectedAt").lean();
    return { connected: Boolean(doc), connectedAt: doc?.connectedAt ?? null };
  }

  async beginCustomerGoogleDriveConnect(userId: string) {
    const configDoc = await this.settings.findOne({ key: "google-oauth-config" });
    if (!configDoc) throw new BadRequestException("An administrator must configure the Google OAuth application first");
    const { clientId } = JSON.parse(this.decrypt(configDoc.encryptedValue)) as { clientId: string };
    const redirectUri = new URL("/dashboard/backups", env.webUrl).toString();
    if (!redirectUri.startsWith("https://") && !redirectUri.startsWith("http://localhost:")) {
      throw new BadRequestException("Google Drive requires a secure panel URL");
    }
    const state = randomBytes(24).toString("hex");
    await this.settings.create({
      key: "customer-google-oauth-state:" + state,
      encryptedValue: this.encrypt(JSON.stringify({ userId, redirectUri })),
      connectedAt: new Date(),
    });
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: "https://www.googleapis.com/auth/drive.file",
      access_type: "offline",
      prompt: "consent",
      state,
    });
    return { url: "https://accounts.google.com/o/oauth2/v2/auth?" + params.toString(), redirectUri };
  }

  async exchangeCustomerGoogleDriveCode(userId: string, code: string, state: string) {
    if (!code || !/^[a-f0-9]{48}$/.test(state)) throw new BadRequestException("Invalid Google OAuth callback");
    const key = "customer-google-oauth-state:" + state;
    const pending = await this.settings.findOneAndDelete({ key });
    if (!pending || !pending.connectedAt || Date.now() - pending.connectedAt.getTime() > 600_000) {
      throw new BadRequestException("Google OAuth request expired");
    }
    const data = JSON.parse(this.decrypt(pending.encryptedValue)) as { userId: string; redirectUri: string };
    if (data.userId !== userId) throw new BadRequestException("OAuth state does not belong to this user");
    const configDoc = await this.settings.findOne({ key: "google-oauth-config" });
    if (!configDoc) throw new BadRequestException("Google OAuth is not configured");
    const config = JSON.parse(this.decrypt(configDoc.encryptedValue)) as { clientId: string; clientSecret: string };
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        grant_type: "authorization_code",
        redirect_uri: data.redirectUri,
      }),
    });
    const result = await response.json() as { refresh_token?: string; error_description?: string; error?: string };
    if (!response.ok || !result.refresh_token) {
      throw new BadRequestException(result.error_description ?? result.error ?? "Google did not issue a refresh token; reconnect with consent");
    }
    await this.settings.findOneAndUpdate(
      { key: "customer-google-drive:" + userId },
      { $set: { encryptedValue: this.encrypt(JSON.stringify({ refreshToken: result.refresh_token })), connectedAt: new Date(), updatedBy: userId } },
      { upsert: true },
    );
    return { connected: true };
  }

  async customerGoogleDriveAccessToken(userId: string): Promise<string> {
    const [tokenDoc, configDoc] = await Promise.all([
      this.settings.findOne({ key: "customer-google-drive:" + userId }),
      this.settings.findOne({ key: "google-oauth-config" }),
    ]);
    if (!tokenDoc || !configDoc) throw new BadRequestException("Connect your own Google Drive first");
    const { refreshToken } = JSON.parse(this.decrypt(tokenDoc.encryptedValue)) as { refreshToken: string };
    const config = JSON.parse(this.decrypt(configDoc.encryptedValue)) as { clientId: string; clientSecret: string };
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }),
    });
    const data = await response.json() as { access_token?: string; error_description?: string; error?: string };
    if (!response.ok || !data.access_token) throw new BadRequestException(data.error_description ?? data.error ?? "Reconnect your Google Drive");
    return data.access_token;
  }

  async disconnectCustomerGoogleDrive(userId: string) {
    await this.settings.deleteOne({ key: "customer-google-drive:" + userId });
    return { connected: false };
  }

  async disconnectGoogleDrive(actorId: string) {
    await this.settings.deleteMany({ key: { $in: ["google-drive", "google-oauth-config"] } });
    await this.settings.deleteMany({ key: { $regex: "^google-oauth-state:" } });
    this.logger.warn("Google Drive disconnected by " + actorId);
    return { connected: false };
  }

  async disconnectCloudflare(actorId: string) {
    if ((await this.settings.db.collection<{_id:string;enabled:boolean}>("platform_settings").findOne({_id:"under-attack"}))?.enabled) throw new ConflictException("Disable Under Attack Mode before changing security credentials.");
    await this.settings.deleteOne({ key: "cloudflare" });
    this.logger.warn("Cloudflare integration disconnected by " + actorId);
    return { connected: false };
  }

  async disconnectFirebase(actorId: string) {
    if (this.firebaseApp) {
      const appSdk = await import("firebase-admin/app");
      await appSdk.deleteApp(this.firebaseApp).catch(() => undefined);
      this.firebaseApp = null;
    }
    await this.settings.deleteMany({ key: { $in: ["firebase-service-account", "firebase-web-config"] } });
    this.logger.warn(`Firebase integration disconnected by admin ${actorId}`);
    return { connected: false };
  }
}



