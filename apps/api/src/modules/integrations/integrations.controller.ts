import { Body, Controller, Delete, Get, Headers, Post } from "@nestjs/common";
import { Throttle } from "@nestjs/throttler";
import { Roles, CurrentUser, type AuthUser } from "../../common/auth.decorators";
import { IntegrationsService } from "./integrations.service";

@Controller("integrations")
@Roles("owner", "admin")
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Get("captcha")
  captchaStatus() { return this.integrations.captchaStatus(); }

  @Post("captcha")
  @Roles("owner")
  @Throttle({default:{ttl:60000,limit:10}})
  captchaSave(@Body() dto: {enabled: boolean; siteKey?: string; secretKey?: string; testToken?: string}, @CurrentUser() actor: AuthUser) {
    return this.integrations.saveCaptcha(dto, actor.id);
  }

  @Get("modrinth")
  modrinthStatus() { return this.integrations.modrinthStatus(); }

  @Post("modrinth")
  @Roles("owner")
  modrinthSave(@Body() dto: {token: string}, @CurrentUser() actor: AuthUser) { return this.integrations.saveModrinthToken(dto.token, actor.id); }

  @Get("discord-mfa")
  discordStatus() { return this.integrations.discordMfaStatus(); }

  @Post("discord-mfa")
  @Roles("owner")
  connectDiscord(@Body() dto: { botToken: string }, @CurrentUser() user: AuthUser) {
    return this.integrations.connectDiscordMfa(dto.botToken, user.id);
  }

  @Get("discord-bridge")
  @Roles("owner")
  discordBridgeStatus() { return this.integrations.discordBridgeStatus(); }

  @Post("discord-bridge")
  @Roles("owner")
  @Throttle({default:{ttl:60000,limit:5}})
  saveDiscordBridge(@Body() dto: { token?: unknown }, @CurrentUser() user: AuthUser) {
    return this.integrations.saveDiscordBridgeToken(dto?.token, user.id);
  }

  @Get("discord-oauth")
  discordOAuthStatus(){return this.integrations.discordOAuthStatus();}
  @Post("discord-oauth") @Roles("owner") @Throttle({default:{ttl:60000,limit:5}})
  discordOAuthSave(@Body() dto:{clientId?:unknown;clientSecret?:unknown},@CurrentUser() user:AuthUser){return this.integrations.saveDiscordOAuth(dto,user.id);}

  @Get("firebase")
  status() {
    return this.integrations.firebaseStatus();
  }

  @Post("firebase")
  @Roles("owner")
  connect(@Body() dto: { serviceAccountJson: string; webConfig?: { apiKey: string; authDomain: string; projectId: string; appId: string; storageBucket?: string; messagingSenderId?: string; googleClientId?: string } }, @CurrentUser() user: AuthUser) {
    return this.integrations.connectFirebase(dto.serviceAccountJson, user.id, dto.webConfig);
  }


  @Get("cloudflare")
  cloudflareStatus() {
    return this.integrations.cloudflareStatus();
  }

  @Post("cloudflare")
  @Roles("owner")
  connectCloudflare(@Body() dto: { apiToken: string; zoneId: string }, @CurrentUser() user: AuthUser) {
    return this.integrations.connectCloudflare(dto.apiToken, dto.zoneId, user.id);
  }

  @Delete("cloudflare")
  @Roles("owner")
  disconnectCloudflare(@CurrentUser() user: AuthUser) {
    return this.integrations.disconnectCloudflare(user.id);
  }

  @Get("minecraft-dns")
  minecraftDnsStatus() { return this.integrations.minecraftDnsStatus(); }

  @Post("minecraft-dns")
  @Roles("owner")
  saveMinecraftDns(@Body() dto: { domain: string; zoneId: string; apiToken: string; preserveExisting?:boolean }, @CurrentUser() user: AuthUser) {
    return this.integrations.saveMinecraftDns(dto, user.id);
  }

  @Post("minecraft-dns/validate")
  @Roles("owner")
  validateMinecraftDns(@Body() dto: {domain:string;zoneId:string;apiToken:string}) { return this.integrations.validateMinecraftDns(dto); }

  @Post("minecraft-dns/legacy-token")
  @Roles("owner")
  rotateLegacyMinecraftDns(@Body() dto: {domain:string;zoneId:string;apiToken:string}, @CurrentUser() user:AuthUser) {return this.integrations.rotateLegacyMinecraftDns(dto,user.id);}

  @Delete("minecraft-dns")
  @Roles("owner")
  resetMinecraftDns(@CurrentUser() user:AuthUser) {return this.integrations.resetMinecraftDns(user.id);}

  @Get("google-drive")
  googleDriveStatus() {
    return this.integrations.googleDriveStatus();
  }

  @Post("google-drive/connect")
  @Roles("owner")
  beginGoogleDriveConnect(@Body() dto: { clientId: string; clientSecret: string }, @CurrentUser() user: AuthUser, @Headers("origin") origin?: string) {
    return this.integrations.beginGoogleDriveConnect(dto.clientId, dto.clientSecret, user.id, origin);
  }

  @Post("google-drive/exchange")
  @Roles("owner")
  exchangeGoogleDriveCode(@Body() dto: { code: string; state: string }) {
    return this.integrations.exchangeGoogleDriveCode(dto.code, dto.state);
  }

  @Delete("google-drive")
  @Roles("owner")
  disconnectGoogleDrive(@CurrentUser() user: AuthUser) {
    return this.integrations.disconnectGoogleDrive(user.id);
  }

  @Delete("firebase")
  @Roles("owner")
  disconnect(@CurrentUser() user: AuthUser) {
    return this.integrations.disconnectFirebase(user.id);
  }
}


