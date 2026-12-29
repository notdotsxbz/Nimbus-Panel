import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Res, StreamableFile, UnauthorizedException } from "@nestjs/common";
import type { Response } from "express";
import { CurrentUser, Roles, type AuthUser } from "../../common/auth.decorators";
import { Public } from "../../common/public.decorator";
import { UsersService } from "../users/users.service";
import { BackupDownloadTickets } from "./download-tickets";
import { BackupsService } from "./backups.service";
import { IntegrationsService } from "../integrations/integrations.service";

@Controller("backups")
export class BackupsController {
  private readonly tickets = new BackupDownloadTickets();
  constructor(private readonly backups: BackupsService, private readonly integrations: IntegrationsService, private readonly users: UsersService) {}

  @Get("google-drive")
  customerDriveStatus(@CurrentUser() user: AuthUser) {
    return this.integrations.customerGoogleDriveStatus(user.id);
  }

  @Post("google-drive/connect")
  customerDriveConnect(@CurrentUser() user: AuthUser) {
    return this.integrations.beginCustomerGoogleDriveConnect(user.id);
  }

  @Post("google-drive/exchange")
  customerDriveExchange(@CurrentUser() user: AuthUser, @Body() dto: { code: string; state: string }) {
    return this.integrations.exchangeCustomerGoogleDriveCode(user.id, dto.code, dto.state);
  }

  @Delete("google-drive")
  customerDriveDisconnect(@CurrentUser() user: AuthUser) {
    return this.integrations.disconnectCustomerGoogleDrive(user.id);
  }

  @Get()
  list(@CurrentUser() user: AuthUser, @Query("serviceId") serviceId?: string) {
    return this.backups.list(user, serviceId);
  }

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: { serviceId: string; trigger?: string; destination?: string },
  ) {
    return this.backups.create(dto.serviceId, user, dto.trigger ?? "manual", dto.destination ?? "gdrive");
  }

  @Post("downloadable")
  createDownloadable(@CurrentUser() user: AuthUser, @Body() dto: { serviceId: string }) {
    return this.backups.create(dto.serviceId, user, "manual", "local", true);
  }

  @Post(":id/download-ticket")
  async issueDownloadTicket(@Param("id") id: string, @CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    await this.backups.downloadableService(id, user);
    res.setHeader("Cache-Control", "private, no-store");
    return { ticket: this.tickets.issue(id, user) };
  }

  // Browser form submission uses a narrowly scoped, one-use grant in the POST body.
  // The normal JWT-only GET endpoint is preserved.
  @Public()
  @Post(":id/download-ticket/redeem")
  @HttpCode(200)
  async redeemDownloadTicket(@Param("id") id: string, @Body() body: { ticket?: string }, @Res({ passthrough: true }) res: Response) {
    const user = this.tickets.consume(id, body?.ticket);
    const currentVersion = await this.users.getTokenVersion(user.id);
    if (currentVersion < 0 || currentVersion !== user.sessionTokenVersion) throw new UnauthorizedException("Session revoked");
    return this.download(id, user, res);
  }

  @Get(":id/download")
  async download(@Param("id") id: string, @CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    const archive = await this.backups.download(id, user);
    res.setHeader("Cache-Control", "private, no-store");
    const length = Number(archive.headers["content-length"]);
    return new StreamableFile(archive.data, { type: "application/x-tar", disposition: `attachment; filename="nimbus-${id}.tar"`, ...(Number.isSafeInteger(length) && length >= 0 ? { length } : {}) });
  }

  @Post("selected")
  createSelected(@CurrentUser() user: AuthUser, @Body() dto: { serviceIds: string[]; destination?: string }) {
    return this.backups.createSelected(dto?.serviceIds, user, dto?.destination ?? "local");
  }

  @Post("selected/restore")
  restoreSelected(@CurrentUser() user: AuthUser, @Body() dto: { backupIds: string[]; confirm?: boolean }) {
    if (dto?.confirm !== true) throw new BadRequestException("Explicit restore confirmation is required");
    return this.backups.restoreSelected(dto.backupIds, user);
  }

  @Post(":id/verify")
  @Roles("owner","admin")
  verify(@Param("id") id:string,@CurrentUser() user:AuthUser){return this.backups.verifyLocal(id,user);}

  @Post(":id/restore")
  restore(@Param("id") id: string, @CurrentUser() user: AuthUser, @Body() dto: { confirm?: boolean }) {
    if (dto?.confirm !== true) throw new BadRequestException("Explicit restore confirmation is required");
    return this.backups.restore(id, user);
  }


}
