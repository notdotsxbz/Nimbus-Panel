import { Body, Controller, Delete, Get, Param, Patch, Post, Query } from "@nestjs/common";
import { CurrentUser, Roles, type AuthUser } from "../../common/auth.decorators";
import { SoftwareService } from "./software.service";

@Controller("software")
export class SoftwareController {
  constructor(private readonly software: SoftwareService) {}

  @Get()
  @Roles("owner", "admin")
  list() { return this.software.list(); }

  @Get("search")
  @Roles("owner", "admin")
  search(@Query("q") q = "") { return this.software.searchIds(q); }

  @Post("operations/:operationId/cleanup")
  @Roles("owner", "admin")
  cleanupPreviousContainer(@Param("operationId") operationId: string, @CurrentUser() actor: AuthUser) { return this.software.cleanupPreviousContainer(operationId, actor); }

  @Get("sync-jobs")
  @Roles("owner", "admin")
  syncJobs() { return this.software.listSyncJobs(); }

  @Post("sync-jobs/:jobId/retry")
  @Roles("owner", "admin")
  retrySyncJob(@Param("jobId") jobId: string, @CurrentUser() actor: AuthUser) { return this.software.retrySyncJob(jobId, actor); }

  @Get("operations")
  @Roles("owner", "admin")
  listOperations() { return this.software.listOperations(); }

  @Post()
  @Roles("owner", "admin")
  create(@Body() body: Record<string, unknown>, @CurrentUser() actor: AuthUser) {
    return this.software.create(body as never, actor);
  }

  @Delete(":id")
  @Roles("owner", "admin")
  remove(@Param("id") id: string, @CurrentUser() actor: AuthUser) { return this.software.removeSoftware(id, actor); }

  @Patch(":id")
  @Roles("owner", "admin")
  update(@Param("id") id: string, @Body() body: Record<string, unknown>, @CurrentUser() actor: AuthUser) {
    return this.software.update(id, body as never, actor);
  }

  @Post("provision")
  @Roles("owner", "admin")
  createServiceFromCatalog(@Body() body: Record<string, unknown>, @CurrentUser() actor: AuthUser) {
    return this.software.createServiceFromCatalog(body as never, actor);
  }
  @Post("minecraft/enable-official-choices")
  @Roles("owner")
  enableOfficialChoices(@CurrentUser() actor:AuthUser) { return this.software.enableOfficialMinecraftChoices(actor); }

  @Get("services/:serviceId/official-versions/:softwareId")
  officialVersions(@Param("serviceId") serviceId:string,@Param("softwareId") softwareId:string,@CurrentUser() actor:AuthUser){
    return this.software.officialGameVersions(serviceId,softwareId,actor);
  }
  @Post("services/:serviceId/resolve-version")
  resolveCustomerVersion(@Param("serviceId") serviceId: string, @Body() body:{softwareId:string;version:string}, @CurrentUser() actor:AuthUser) {
    return this.software.resolveMinecraftVersion(body.softwareId, body.version, actor, serviceId);
  }

  @Post(":id/resolve-version")
  @Roles("owner","admin")
  resolveAdminVersion(@Param("id") id:string,@Body() body:{version:string},@CurrentUser() actor:AuthUser) {
    return this.software.resolveMinecraftVersion(id,body.version,actor);
  }

  @Post("services/:serviceId/change")
  changeServiceSoftware(@Param("serviceId") serviceId: string, @Body() body: { softwareId: string; versionId: string }, @CurrentUser() actor: AuthUser) {
    return this.software.changeServiceSoftware(serviceId, body.softwareId, body.versionId, actor);
  }

  @Get("services/:serviceId/operations")
  operations(@Param("serviceId") serviceId: string, @CurrentUser() actor: AuthUser) {
    return this.software.listServiceOperations(serviceId, actor);
  }

  @Get(":id/versions")
  @Roles("owner", "admin")
  versions(@Param("id") id: string, @Query("page") page?: string, @Query("limit") limit?: string) {
    return this.software.listVersions(id, Number(page ?? 1), Number(limit ?? 50));
  }

  @Post(":id/versions")
  @Roles("owner", "admin")
  addVersion(@Param("id") id: string, @Body() body: Record<string, unknown>, @CurrentUser() actor: AuthUser) {
    return this.software.addVersion(id, body as never, actor);
  }

  @Post(":id/preview")
  @Roles("owner", "admin")
  preview(@Param("id") id: string, @CurrentUser() actor: AuthUser) { return this.software.previewVersions(id, actor); }

  @Post(":id/import")
  @Roles("owner", "admin")
  importPreview(@Param("id") id: string, @Body() body: { versions?: string[]; all?: boolean }, @CurrentUser() actor: AuthUser) {
    return this.software.importPreviewVersions(id, body.versions, body.all === true, actor);
  }

  @Post(":id/fetch")
  @Roles("owner", "admin")
  discover(@Param("id") id: string, @CurrentUser() actor: AuthUser) {
    return this.software.discover(id, actor);
  }

  @Post(":id/versions/bulk")
  @Roles("owner", "admin")
  bulkVersions(@Param("id") id: string, @Body() body: { versionIds: string[]; action: string }, @CurrentUser() actor: AuthUser) {
    return this.software.bulkUpdateVersions(id, body.versionIds, body.action, actor);
  }

  @Delete(":id/versions/:versionId")
  @Roles("owner", "admin")
  removeVersion(@Param("id") id: string, @Param("versionId") versionId: string, @CurrentUser() actor: AuthUser) { return this.software.removeVersion(id, versionId, actor); }

  @Patch(":id/versions/:versionId")
  @Roles("owner", "admin")
  updateVersion(@Param("id") id: string, @Param("versionId") versionId: string, @Body() body: { publicationStatus?: string; deprecated?: boolean; recommended?: boolean }, @CurrentUser() actor: AuthUser) {
    return this.software.setVersion(id, versionId, body, actor);
  }

  @Get("for-service/:serviceId")
  customerOptions(@Param("serviceId") serviceId: string, @CurrentUser() actor: AuthUser) {
    return this.software.customerOptions(serviceId, actor);
  }
}
