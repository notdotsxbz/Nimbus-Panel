import { randomBytes } from "node:crypto";
import { Throttle } from "@nestjs/throttler";
import { BadRequestException, NotFoundException, Body, Controller, Delete, Get, Param, Patch, Post, Query } from "@nestjs/common";
import { CurrentUser, Roles, type AuthUser } from "../../common/auth.decorators";
import { UsersService } from "./users.service";
import { IntegrationsService } from "../integrations/integrations.service";
import { env } from "../../config/env";

@Controller("users")
export class UsersController {
  constructor(private readonly users: UsersService, private readonly integrations: IntegrationsService) {}

  @Post()
  @Roles("owner")
  async create(@Body() dto: { email: string; username: string; password: string; role?: string; displayName?: string }) {
    // The integration smoke suite runs without external Firebase credentials.
    // Keep its local-password account path strictly confined to NODE_ENV=test.
    if (env.nodeEnv === "test") {
      return this.users.createCustomer(dto);
    }

    const firebaseUser = await this.integrations.createFirebaseAuthUser(dto.email, dto.password, dto.displayName);
    try {
      return await this.users.createFirebaseCustomer({
        email: dto.email, username: dto.username, role: dto.role,
        displayName: dto.displayName, firebaseUid: firebaseUser.uid,
      });
    } catch (error) {
      await this.integrations.deleteFirebaseAuthUser(firebaseUser.uid);
      throw error;
    }
  }

  @Get()
  @Roles("owner", "admin", "staff")
  list(@Query("q") q?: string, @Query("page") page = "1") {
    const offset=(Math.max(1,Math.min(100000,Math.floor(Number(page)||1)))-1)*25;
    const query=typeof q==="string"?q.trim().slice(0,150):"";
    return query?this.users.smartSearchUsers(query,25,offset):this.users.list({},25,offset);
  }

  /** Separate, minimal customer directory for service assignment. */
  @Get("assignable")
  @Roles("owner", "admin")
  assignable(@Query("q") q?: string, @Query("page") page = "1") {
    const query=typeof q==="string"?q.trim().slice(0,150):"";
    const requested=typeof page==="string"?Number(page):1;
    const current=Number.isFinite(requested)?Math.max(1,Math.min(10000,Math.floor(requested))):1;
    return this.users.listAssignableCustomers(query,current);
  }

  @Get(":id")
  @Roles("owner", "admin", "staff")
  get(@Param("id") id: string) {
    return this.users.findById(id);
  }

  @Post("me/password")
  @Throttle({default:{ttl:60000,limit:5}})
  async changeOwnPassword(@CurrentUser() actor:AuthUser,@Body() body:{current?:string;next?:string}){
    if(typeof body.current!=="string"||!body.current||body.current.length>256||typeof body.next!=="string"||body.next.length<8||body.next.length>72||Buffer.byteLength(body.next)>72)throw new BadRequestException("Enter the current password and a new password of at least 8 characters (maximum 72 bytes)");
    const user=await this.users.findById(actor.id);
    if(!user)throw new NotFoundException();
    if(user.firebaseUid){
      await this.integrations.changeOwnFirebasePassword(user.firebaseUid,user.email,body.current,body.next);
      await this.users.revokeAfterPasswordChange(actor.id);
      return {ok:true};
    }
    return this.users.changePassword(actor.id,body.current,body.next);
  }

  @Post(":id/password")
  @Roles("owner")
  async resetAuth(@Param("id") id: string, @CurrentUser() actor: AuthUser) {
    const temp = "Nb-" + randomBytes(18).toString("base64url");
    const user = await this.users.findById(id);
    if (!user) return null;
    if (user.firebaseUid) {
      await this.integrations.updateFirebaseAuthUserPassword(user.firebaseUid, temp);
    } else {
      const firebaseUser = await this.integrations.createFirebaseAuthUser(user.email, temp);
      await this.users.markFirebaseAccount(id, firebaseUser.uid, actor.id);
    }
    return { temporaryPassword: temp };
  }

  @Patch(":id/suspended")
  @Roles("owner", "admin")
  setSuspended(@Param("id") id: string, @Body() dto: { suspended: boolean }, @CurrentUser() actor: AuthUser) {
    return this.users.setSuspendedWithRevocation(id, dto.suspended, actor.id);
  }

  /** Role change: owner may grant/revoke any role; admins manage customer/staff. */
  @Patch(":id/role")
  @Roles("owner", "admin")
  changeRole(@Param("id") id: string, @Body() dto: { role: string }, @CurrentUser() actor: AuthUser) {
    return this.users.changeRole(id, dto.role, actor);
  }

  /** Soft deletion — audit and billing records preserved, sessions revoked. */
  @Delete(":id")
  @Roles("owner", "admin")
  async delete(@Param("id") id: string, @CurrentUser() actor: AuthUser) {
    const target = await this.users.findById(id);
    const result = await this.users.deleteUser(id, actor);
    if (target?.firebaseUid) await this.integrations.deleteFirebaseAuthUser(target.firebaseUid);
    return result;
  }

  @Patch("me/username")
  changeUsername(@CurrentUser() actor: AuthUser, @Body() dto: { username: string }) {
    return this.users.changeUsername(actor.id, dto.username);
  }

}

