import { AllocationsModule } from "../allocations/allocations.module";
import { DomainsModule } from "../domains/domains.module";
import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";
import { AuditModule } from "../audit/audit.module";
import { NodesModule } from "../nodes/nodes.module";
import { Service, ServiceSchema } from "./service.schema";
import { User, UserSchema } from "../users/user.schema";
import { ServicesController } from "./services.controller";
import { ServicesService } from "./services.service";

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Service.name, schema: ServiceSchema }, { name: User.name, schema: UserSchema }]),
    NodesModule,
    AuditModule,
    DomainsModule,
    AllocationsModule,
  ],
  controllers: [ServicesController],
  providers: [ServicesService],
  exports: [ServicesService],
})
export class ServicesModule {}
