import { MinecraftAlias, MinecraftAliasSchema } from "./minecraft-alias.schema";
import { MinecraftAliasesService } from "./minecraft-aliases.service";
import { MinecraftAliasesController } from "./minecraft-aliases.controller";
import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { AuditModule } from "../audit/audit.module";
import { IntegrationsModule } from "../integrations/integrations.module";
import { Domain, DomainSchema } from "./domain.schema";
import { DomainsController } from "./domains.controller";
import { DomainsService } from "./domains.service";

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Domain.name, schema: DomainSchema }, { name: MinecraftAlias.name, schema: MinecraftAliasSchema }]),
    AuditModule,
    IntegrationsModule,
  ],
  controllers: [DomainsController, MinecraftAliasesController],
  providers: [DomainsService, MinecraftAliasesService],
  exports: [DomainsService, MinecraftAliasesService],
})
export class DomainsModule {}
