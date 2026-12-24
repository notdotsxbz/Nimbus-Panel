import { Body, Controller, Delete, Get, Param, Patch, Post } from "@nestjs/common";
import { CurrentUser, type AuthUser } from "../../common/auth.decorators";
import { MinecraftAliasesService } from "./minecraft-aliases.service";

@Controller("services/:serviceId/minecraft-addresses")
export class MinecraftAliasesController {
  constructor(private readonly addresses: MinecraftAliasesService) {}
  @Get()
  list(@Param("serviceId") id: string, @CurrentUser() user: AuthUser) { return this.addresses.list(id, user.id); }
  @Post()
  create(@Param("serviceId") id: string, @CurrentUser() user: AuthUser, @Body() dto: { name: string; replaceId?: string }) { return this.addresses.create(id, user.id, dto.name, dto.replaceId); }
  @Patch("primary")
  primary(@Param("serviceId") id: string, @CurrentUser() user: AuthUser, @Body() dto: { aliasId: string | null }) { return this.addresses.primary(id, user.id, dto.aliasId); }
  @Delete(":aliasId")
  remove(@Param("serviceId") id: string, @Param("aliasId") aliasId: string, @CurrentUser() user: AuthUser) { return this.addresses.remove(id, user.id, aliasId); }
}

