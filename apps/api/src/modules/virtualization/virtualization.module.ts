import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { NodesModule } from "../nodes/nodes.module";
import { AuditModule } from "../audit/audit.module";
import { IntegrationsModule } from "../integrations/integrations.module";
import { UsersModule } from "../users/users.module";
import { VirtualMachine, VirtualMachineSchema } from "./vm.schema";
import { ProxmoxClient } from "./proxmox.client";
import { VirtualizationController } from "./virtualization.controller";
import { VmConsoleController, VmConsoleGateway, VmConsoleTickets } from "./vm-console";
import { VirtualizationService } from "./virtualization.service";
@Module({ imports: [MongooseModule.forFeature([{ name: VirtualMachine.name, schema: VirtualMachineSchema }]), AuditModule, UsersModule, IntegrationsModule, NodesModule], controllers: [VirtualizationController,VmConsoleController], providers: [ProxmoxClient, VirtualizationService,VmConsoleTickets,VmConsoleGateway], exports: [VirtualizationService, ProxmoxClient] })
export class VirtualizationModule {}
