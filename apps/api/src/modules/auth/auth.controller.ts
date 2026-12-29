import {
  Body,
  Controller,
  Delete,
  Param,
  Get,
  HttpCode,
  NotFoundException,
  Post,
  Patch,
  Res,
  UnauthorizedException,
} from "@nestjs/common";
import { PortalContentService } from "../portal/portal.module";
import { captchaConfig, verifyCaptcha } from "./captcha";
import { MaintenanceService } from "../maintenance/maintenance.module";
import { EmailOtp } from "./email-otp";
import { DiscordMfa } from "./discord-mfa";
import { JwtService } from "@nestjs/jwt";
import { Throttle } from "@nestjs/throttler";
import type { Response } from "express";
import { env } from "../../config/env";
import { IntegrationsService } from "../integrations/integrations.service";
import { AuditService } from "../audit/audit.service";
import { UsersService } from "../users/users.service";
import { CurrentUser, Roles, type AuthUser } from "../../common/auth.decorators";
import { Public } from "../../common/public.decorator";
import { JWT_COOKIE } from "../../common/constants";

@Controller("auth")
export class AuthController {
  constructor(
    private readonly users: UsersService,
    private readonly jwt: JwtService,
    private readonly integrations: IntegrationsService,
    private readonly audit: AuditService,
    private readonly discord: DiscordMfa,
    private readonly maintenance: MaintenanceService,
    private readonly portal: PortalContentService,
    private readonly emailOtp: EmailOtp,
  ) {}

  @Public()
  @Post("owner-bootstrap")
  @HttpCode(200)
  @Throttle({ default: { ttl: 60000, limit: 3 } })
  async bootstrapOwner(@Body() body: { email: string; password: string }) {
    const owner = await this.users.verifyBootstrapOwner(body.email, body.password);
    if ((await this.discord.status(owner._id.toString())).enabled) throw new UnauthorizedException("Discord MFA is enabled; use the normal login flow");
    const firebaseUser = await this.integrations.createFirebaseAuthUser(owner.email, body.password);
    await this.users.linkFirebaseUid(owner, firebaseUser.uid);
    return { ok: true };
  }

  /**
   * First-install recovery path. Only the existing owner account can use its
   * installer password, and only until both Firebase Admin and Web config are
   * connected. This creates no account and is rate-limited.
   */
  @Public()
  @Post("owner-local-bootstrap-login")
  @HttpCode(200)
  @Throttle({ default: { ttl: 60000, limit: 5 } })
  async ownerLocalBootstrapLogin(
    @Body() body: { email?: string; password?: string; captchaToken?: string; termsVersion?: string },
    @Res({ passthrough: true }) res: Response,
  ) {
    const acceptedVersion=await this.portal.requireTerms(body?.termsVersion);
    await verifyCaptcha(body?.captchaToken, "login", fetch, await this.integrations.captchaCredentials());
    const status = await this.integrations.firebaseStatus();
    if (status.connected && status.webConfigured) throw new NotFoundException();

    const user = await this.users.verifyCredentials(
      (body?.email ?? "").trim().toLowerCase(),
      body?.password ?? "",
    );
    if (!user || user.role !== "owner" || user.suspended || user.deletedAt) {
      throw new UnauthorizedException("Invalid credentials");
    }

    await this.maintenance.assertAccess(user.role);
    await this.portal.accepted(user._id.toString(),acceptedVersion);
    const challenge = await this.discord.loginChallenge(user._id.toString());
    if (challenge) return challenge;
    await this.users.recordLogin(user._id.toString(), true);
    await this.audit.log({
      actorId: user._id.toString(),
      action: "auth.owner.localBootstrapLogin",
      sensitive: true,
    });
    const token = await this.signSession(user,false,res.req?.headers['user-agent']);
    this.setCookie(res, token);
    return { token, user: this.publicUser(user), redirect: this.routeForRole(user.role) };
  }

  /** Local-password auth exists only for isolated CI integration tests. */
  @Public()
  @Post("test-login")
  @HttpCode(200)
  async testLogin(
    @Body() body: { identifier: string; password: string },
    @Res({ passthrough: true }) res: Response,
  ) {
    if (env.nodeEnv !== "test") throw new NotFoundException();
    const user = await this.users.verifyCredentials(body.identifier, body.password);
    if (!user || user.suspended || user.deletedAt) {
      throw new UnauthorizedException("Invalid credentials");
    }
    await this.maintenance.assertAccess(user.role);
    const challenge = await this.discord.loginChallenge(user._id.toString());
    if (challenge) return challenge;
    await this.users.recordLogin(user._id.toString(), true);
    const token = await this.signSession(user,false,res.req?.headers['user-agent']);
    this.setCookie(res, token);
    return { token, user: this.publicUser(user), redirect: this.routeForRole(user.role) };
  }

  @Public()
  @Get("captcha")
  async captcha() { return captchaConfig(await this.integrations.captchaCredentials()); }

  @Public()
  @Get("firebase-config")
  firebaseConfig() {
    return this.integrations.publicFirebaseConfig();
  }

  /** Public self-registration: every new account is a customer and receives no services. */
  @Public()
  @Post("register")
  @HttpCode(200)
  @Throttle({ default: { ttl: 60000, limit: 5 } })
  async register(@Body() body: { idToken?: string; username?: string; captchaToken?: string; termsVersion?: string }, @Res({ passthrough: true }) res: Response) {
    const acceptedVersion=await this.portal.requireTerms(body?.termsVersion);
    await verifyCaptcha(body?.captchaToken, "register", fetch, await this.integrations.captchaCredentials());
    await this.maintenance.assertAccess("customer");
    if (!body?.idToken) throw new UnauthorizedException("Firebase ID token is required");
    const decoded = await this.integrations.verifyIdToken(body.idToken);
    if (!decoded.email) throw new UnauthorizedException("A verified email address is required");
    let user = await this.users.findByFirebaseUid(decoded.uid);
    if (!user) {
      const existingEmail = await this.users.findByEmail(decoded.email);
      if (existingEmail) throw new UnauthorizedException("An account with this email already exists. Sign in instead.");
      user = await this.users.createFirebaseUser(decoded.uid, decoded.email, decoded.name, body.username, (await this.integrations.emailOtpCredentials()).enabled);
    } else if (body.username && user.username !== body.username.trim().toLowerCase()) {
      if ((await this.discord.status(user._id.toString())).enabled) throw new UnauthorizedException("Sign in with your second factor before changing your username");
      // A Firebase account may already exist when a username collision is
      // corrected in the registration wizard. Re-verify through Firebase and
      // allow that same account to choose its final unique Nimbus username.
      user = await this.users.changeUsername(user._id.toString(), body.username);
      if (!user) throw new UnauthorizedException("Could not update this account's username");
    }
    if (user.role !== "customer" || user.deletedAt || user.suspended) throw new UnauthorizedException("This account cannot self-register");
    await this.maintenance.assertAccess(user.role);
    await this.portal.accepted(user._id.toString(),acceptedVersion);
    const challenge = await this.discord.loginChallenge(user._id.toString());
    if (challenge) return challenge;
    if (user.registrationEmailOtpPending) {
      const emailChallenge = await this.emailOtp.registrationChallenge(user._id.toString());
      if (emailChallenge) return emailChallenge;
      // Admin disabled registration verification; finish through registration.
      user.registrationEmailOtpPending = false;
      await user.save();
    }
    await this.users.recordLogin(user._id.toString(), true);
    await this.audit.log({ actorId: user._id.toString(), action: "auth.register", sensitive: true });
    const token = await this.signSession(user,false,res.req?.headers['user-agent']);
    this.setCookie(res, token);
    return { token, user: this.publicUser(user), redirect: this.routeForRole(user.role) };
  }

  /** Firebase ID token login (email/password or Google). */
  @Public()
  @Post("firebase")
  @HttpCode(200)
  @Throttle({ default: { ttl: 60000, limit: 10 } })
  async firebaseLogin(
    @Body() body: { idToken: string; captchaToken?: string; termsVersion?: string },
    @Res({ passthrough: true }) res: Response,
  ) {
    const acceptedVersion=await this.portal.requireTerms(body?.termsVersion);
    await verifyCaptcha(body?.captchaToken, "login", fetch, await this.integrations.captchaCredentials());
    const decoded = await this.integrations.verifyIdToken(body.idToken).catch(async error=>{await this.audit.log({action:"auth.login.failed",sensitive:true});throw error;});
    let user = await this.users.findByFirebaseUid(decoded.uid);
    if (!user && decoded.email) user = await this.users.findByEmail(decoded.email);
    // Firebase sign-in must never provision a Nimbus account. An owner must
    // create the account in the panel first; only then can its email be linked.
    if (!user || user.deletedAt) {
      await this.audit.log({action:"auth.login.failed",sensitive:true});
      throw new UnauthorizedException("This account has not been created by the Nimbus owner");
    }
    if (user.firebaseUid && user.firebaseUid !== decoded.uid) {
      throw new UnauthorizedException("This Nimbus account is already linked to another Firebase user");
    }
    await this.maintenance.assertAccess(user.role);
    if (!user.firebaseUid) {
      user.firebaseUid = decoded.uid;
      await user.save();
    }
    if (user.suspended) {await this.audit.log({actorId:String(user._id),action:"auth.login.failed",sensitive:true});throw new UnauthorizedException("Account suspended");}
    if (user.registrationEmailOtpPending) throw new UnauthorizedException("Complete email verification on the registration page before signing in.");
    await this.portal.accepted(user._id.toString(),acceptedVersion);
    const challenge = await this.discord.loginChallenge(user._id.toString());
    if (challenge) return challenge;
    await this.users.recordLogin(user._id.toString(), true);
    await this.audit.log({actorId:String(user._id),action:"auth.login",sensitive:true});
    const token = await this.signSession(user,false,res.req?.headers['user-agent']);
    this.setCookie(res, token);
    return { token, user: this.publicUser(user), redirect: this.routeForRole(user.role) };
  }

  @Roles("owner","admin") @Get("email-otp/status")
  emailOtpStatus(){return this.emailOtp.status();}

  @Roles("owner","admin") @Patch("email-otp/settings") @Throttle({default:{ttl:60000,limit:5}})
  async saveEmailOtp(@Body() dto:{apiKey?:unknown;fromEmail?:unknown;templateId?:unknown;otpVariable?:unknown;enabled?:unknown},@CurrentUser() user:AuthUser){
    const status=await this.integrations.saveEmailOtp(dto,user.id);
    await this.audit.log({actorId:user.id,action:"auth.email-otp.settings",detail:"Enabled: "+status.enabled,sensitive:true});
    return status;
  }

  @Roles("owner","admin") @Post("email-otp/test") @Throttle({default:{ttl:60000,limit:1}})
  async emailOtpTest(@CurrentUser() user:AuthUser,@Body() expected?:{templateId?:unknown;otpVariable?:unknown;fromEmail?:unknown}){
    const result=await this.emailOtp.test(user.id,expected&&Object.keys(expected).length?expected:undefined);
    await this.audit.log({actorId:user.id,action:"auth.email-otp.test",sensitive:true});
    return result;
  }

  @Public() @Post("email-otp/verify") @HttpCode(200) @Throttle({default:{ttl:60000,limit:10}})
  async verifyEmailOtp(@Body() body:{challengeId:string;code:string},@Res({passthrough:true}) res:Response){
    const user=await this.emailOtp.verify(body?.challengeId,body?.code).catch(async error=>{await this.audit.log({action:"auth.mfa.failed",sensitive:true});throw error;});
    await this.maintenance.assertAccess(user.role);
    await this.users.recordLogin(String(user._id),true);
    const token=await this.signSession(user,false,res.req?.headers['user-agent']);
    this.setCookie(res,token);
    return {token,user:this.publicUser(user),redirect:this.routeForRole(user.role)};
  }

  @Get("discord-mfa")
  status(@CurrentUser() user:AuthUser){return this.discord.status(user.id);}

  private requireFresh(user:AuthUser){
    if(!user.sessionIssuedAt||Date.now()/1000-user.sessionIssuedAt>600||user.mustChangePassword)throw new UnauthorizedException("Sign in again before changing your second factor.");
  }
  @Post("discord-mfa/setup")
  @Throttle({default:{ttl:60000,limit:3}})
  setup(@CurrentUser() user:AuthUser,@Body() body:{discordId?:string;disable?:boolean}){
    this.requireFresh(user);
    return this.discord.setup(user.id,body.discordId??"",body.disable===true);
  }
  @Post("discord-mfa/oauth/start") @Throttle({default:{ttl:60000,limit:3}})
  discordOAuthStart(@CurrentUser() user:AuthUser){this.requireFresh(user);return this.discord.oauthStart(user.id);}
  @Post("discord-mfa/oauth/complete") @Throttle({default:{ttl:60000,limit:3}})
  discordOAuthComplete(@CurrentUser() user:AuthUser,@Body() body:{code?:unknown;state?:unknown}){this.requireFresh(user);return this.discord.oauthComplete(user.id,body?.code,body?.state);}
  @Post("discord-mfa/confirm")
  @Throttle({default:{ttl:60000,limit:10}})
  async confirmMfa(@CurrentUser() user:AuthUser,@Body() body:{challengeId:string;code:string},@Res({passthrough:true}) res:Response){
    this.requireFresh(user);
    const updated=await this.discord.verify(body.challengeId,body.code,"setup",user.id);
    // Revoke old sessions by version, then issue a replacement only to the confirming session.
    const token=await this.signSession(updated,Boolean(updated.discordMfaId),res.req?.headers['user-agent']);
    this.setCookie(res,token);
    return {ok:true,token,user:this.publicUser(updated),redirect:this.routeForRole(updated.role)};
  }
  @Public()
  @Post("discord-mfa/verify")
  @HttpCode(200)
  @Throttle({default:{ttl:60000,limit:10}})
  async verifyMfa(@Body() body:{challengeId:string;code:string},@Res({passthrough:true}) res:Response){
    const user=await this.discord.verify(body.challengeId,body.code,"login").catch(async error=>{await this.audit.log({action:"auth.mfa.failed",sensitive:true});throw error;});
    await this.users.recordLogin(user._id.toString(),true);
    await this.maintenance.assertAccess(user.role);
    const token=await this.signSession(user,true,res.req?.headers['user-agent']);
    this.setCookie(res,token);
    return {token,user:this.publicUser(user),redirect:this.routeForRole(user.role)};
  }

  @Post("logout")
  @HttpCode(200)
  async logout(@CurrentUser() user:AuthUser,@Res({ passthrough: true }) res: Response) {
    if(user.sessionId)await this.users.revokeSession(user.id,user.sessionId);
    res.clearCookie(JWT_COOKIE, this.cookieOptions());
    return { ok: true };
  }

  @Get("sessions")
  sessions(@CurrentUser() user:AuthUser){return this.users.listSessions(user.id,user.sessionTokenVersion??0,user.sessionId);}
  @Delete("sessions/:id")
  revokeSession(@Param("id") id:string,@CurrentUser() user:AuthUser){return this.users.revokeSession(user.id,id);}

  @Get("me")
  async me(@CurrentUser() user: AuthUser) {
    const full = await this.users.findById(user.id);
    if (!full) throw new NotFoundException();
    return {...this.publicUser(full),createdAt:full.createdAt};
  }

  private async signSession(user: { _id: unknown; email: string; username: string; role: string; mustChangePassword?: boolean; tokenVersion?: number; registrationEmailOtpPending?: boolean }, discordMfaVerified=false,device?:unknown) {
    if(user.registrationEmailOtpPending)throw new UnauthorizedException("Complete registration email verification first.");
    await this.maintenance.assertAccess(user.role);
    await this.audit.log({actorId:String(user._id),action:"auth.login",sensitive:true});
    const sid=await this.users.createSession(String(user._id),user.tokenVersion??0,device);
    return this.jwt.signAsync({
      sid,
      sub: user._id!.toString(),
      email: user.email,
      username: user.username,
      role: user.role,
      mustChangePassword: user.mustChangePassword ?? false,
      tokenVersion: user.tokenVersion ?? 0,
      discordMfaVerified,
    }, { expiresIn: "7d" });
  }

  private routeForRole(role: string): string {
    return role === "customer" ? "/dashboard" : "/admin";
  }

  private cookieOptions() {
    return {
      httpOnly: true,
      secure: env.nodeEnv === "production",
      sameSite: "lax" as const,
      path: "/",
    };
  }

  private setCookie(res: Response, token: string) {
    res.cookie(JWT_COOKIE, token, {
      ...this.cookieOptions(),
      maxAge: 7 * 24 * 3600 * 1000,
    });
  }

  private publicUser(user: { _id: unknown; email: string; username: string; role: string; mustChangePassword?: boolean }) {
    return {
      id: user._id!.toString(),
      email: user.email,
      username: user.username,
      role: user.role,
      mustChangePassword: user.mustChangePassword ?? false,
    };
  }
}



