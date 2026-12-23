import { Body, Controller, Delete, Get, Param, Post, Query } from "@nestjs/common";
import { CurrentUser, type AuthUser } from "../../common/auth.decorators";
import { Roles } from "../../common/auth.decorators";
import { TicketsService } from "./tickets.service";
import { Throttle } from "@nestjs/throttler";

@Controller("tickets")
export class TicketsController {
  constructor(private readonly tickets: TicketsService) {}

  /** Any authenticated customer can create a support ticket. */
  @Post()
  @Throttle({default:{ttl:60000,limit:5}})
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: { subject?: string; body?: string; priority?: string; aiConsent?: boolean },
  ) {
    return this.tickets.create(user.id, user.role, dto);
  }

  /** Customers get their own tickets; staff gets everything. */
  @Get()
  list(@CurrentUser() user: AuthUser, @Query("status") status?: string) {
    return this.tickets.listFor(user, status);
  }

  @Get("stats")
  @Roles("owner", "admin", "staff")
  stats() {
    return this.tickets.stats();
  }

  @Get(":id")
  async get(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    const readThrough=new Date().toISOString();
    return {...(await this.tickets.get(id, user)).toObject(),readThrough};
  }

  @Delete(":id")
  delete(@Param("id") id: string, @CurrentUser() user: AuthUser) {
    return this.tickets.delete(id, user);
  }

  @Post(":id/read")
  read(@Param("id") id:string,@CurrentUser() user:AuthUser,@Body() dto:{through?:string}){return this.tickets.read(id,user,dto.through);}
  @Post(":id/ai")
  toggleAI(@Param("id") id:string,@CurrentUser() user:AuthUser,@Body() dto:{enabled?:boolean}){return this.tickets.toggleAI(id,user,dto.enabled);}
  @Post(":id/reply")
  @Throttle({default:{ttl:60000,limit:12}})
  reply(@Param("id") id: string, @CurrentUser() user: AuthUser, @Body() dto: { body?: string }) {
    return this.tickets.reply(id, user, dto.body);
  }

  /** Staff-only status changes (open / in_progress / waiting / closed). */
  @Post(":id/status")
  setStatus(@Param("id") id: string, @CurrentUser() user: AuthUser, @Body() dto: { status?: string }) {
    return this.tickets.setStatus(id, user, dto.status);
  }
}

