import { Module } from "@nestjs/common";
import { AuditModule } from "../audit/audit.module";
import { NodesModule } from "../nodes/nodes.module";
import { ServicesModule } from "../services/services.module";
import { IntegrationsModule } from "../integrations/integrations.module";
import { MinecraftPluginsController } from "./minecraft-plugins.controller";
import { ConsoleFilesController } from "./console-files.controller";

@Module({
  imports: [NodesModule, ServicesModule, AuditModule, IntegrationsModule],
  controllers: [ConsoleFilesController, MinecraftPluginsController],
})
export class ConsoleFilesModule {}
