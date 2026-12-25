import { Body, Controller, Get, Param, Post, Query } from "@nestjs/common";
import { CurrentUser, Roles, type AuthUser } from "../../common/auth.decorators";
import { Throttle } from "@nestjs/throttler";
import { AuditService } from "../audit/audit.service";
import { NotificationsService } from "./notifications.service";

@Controller("notifications")
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService, private readonly audit: AuditService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query("limit") limit = "50") {
    return this.notifications.list(user.id, Math.min(parseInt(limit, 10) || 50, 100));
  }

  @Get("unread-tickets")
  async unreadTickets(@CurrentUser() user:AuthUser){return {count:(await this.notifications.unreadTickets(user.id)).length};}

  @Get("unread-count")
  unreadCount(@CurrentUser() user: AuthUser) {
    return this.notifications.unreadCount(user.id).then((count) => ({ count }));
  }

  @Post(":id/read")
  markRead(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    return this.notifications.markRead(user.id, id);
  }

  @Post("read-all")
  markAllRead(@CurrentUser() user: AuthUser) {
    return this.notifications.markAllRead(user.id);
  }

  /** Owner/admin broadcast — appears on every active account's bell. */
  @Post("broadcast")
  @Roles("owner", "admin")
  @Throttle({default:{ttl:60000,limit:3}})
  async broadcast(@CurrentUser() actor: AuthUser, @Body() dto: { title?: string; body?: string; type?: string; audience?: string }) {
    const result=await this.notifications.broadcast(actor.id, dto);
    await this.audit.log({actorId:actor.id,action:"notifications.broadcast",detail:"Delivered to "+result.delivered+" account(s)",sensitive:true});
    return result;
  }
}

