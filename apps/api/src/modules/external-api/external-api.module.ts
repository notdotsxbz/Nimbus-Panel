import { Module } from "@nestjs/common";
import { MongooseModule, Prop, Schema, SchemaFactory, InjectModel } from "@nestjs/mongoose";
import { BadRequestException, Body, Controller, Delete, Get, Headers, Injectable, Param, Post, UnauthorizedException, ForbiddenException } from "@nestjs/common";
import { Model, Types } from "mongoose";
import { createHash, randomBytes } from "node:crypto";
import { CurrentUser, Roles, type AuthUser } from "../../common/auth.decorators";
import { Public } from "../../common/public.decorator";
import { AuditModule } from "../audit/audit.module";
import { AuditService } from "../audit/audit.service";
import { ServicesModule } from "../services/services.module";
import { ServicesService } from "../services/services.service";
import { UsersModule } from "../users/users.module";
import { UsersService } from "../users/users.service";
import { VirtualizationModule } from "../virtualization/virtualization.module";
import { VirtualizationService } from "../virtualization/virtualization.service";

const SCOPES = ["services:read", "services:power", "virtual-machines:read"] as const;
type Scope = typeof SCOPES[number];
const hash = (secret: string) => createHash("sha256").update(secret).digest("hex");
@Schema({ collection: "external_api_keys", timestamps: true })
class ExternalKey {
  @Prop({ required: true }) name!: string;
  @Prop({ required: true, unique: true, select: false }) digest!: string;
  @Prop({ required: true }) prefix!: string;
  @Prop({ type: Types.ObjectId, required: true, index: true }) ownerId!: Types.ObjectId;
  @Prop({ required: true }) tokenVersion!: number;
  @Prop({ type: [String], enum: [...SCOPES], required: true }) scopes!: Scope[];
  @Prop({ required: true, index: true }) expiresAt!: Date;
  @Prop() revokedAt?: Date;
  @Prop() lastUsedAt?: Date;
}
const ExternalKeySchema = SchemaFactory.createForClass(ExternalKey);

@Injectable()
class ExternalKeys {
  constructor(@InjectModel(ExternalKey.name) private readonly keys: Model<ExternalKey>, private readonly users: UsersService, private readonly audit: AuditService) {}
  async create(body: { name: string; scopes: Scope[]; days: number }, actor: AuthUser) {
    if (typeof body.name !== "string" || !body.name.trim() || body.name.length > 80 || !Array.isArray(body.scopes) || !body.scopes.length || body.scopes.some(s => !SCOPES.includes(s)) || !Number.isInteger(body.days) || body.days < 1 || body.days > 365) throw new BadRequestException("Choose a name, valid scopes and expiry (1–365 days)");
    const owner = await this.users.findById(actor.id);
    if (!owner || owner.suspended || owner.deletedAt || owner.mustChangePassword || !["owner","admin"].includes(owner.role)) throw new ForbiddenException("Complete account setup before creating API keys");
    const version = await this.users.getTokenVersion(actor.id);
    if (version < 0) throw new UnauthorizedException();
    const secret = "nmb_" + randomBytes(32).toString("base64url");
    const key = await this.keys.create({ name: body.name.trim(), ownerId: new Types.ObjectId(actor.id), tokenVersion: version, digest: hash(secret), prefix: secret.slice(0,12), scopes: [...new Set(body.scopes)], expiresAt: new Date(Date.now()+body.days*86400000) });
    await this.audit.log({ actorId: actor.id, action: "external-api.key.create", targetId: key._id.toString(), sensitive: true });
    return { id: key._id.toString(), secret, expiresAt: key.expiresAt };
  }
  async list(actor: AuthUser) {
    const rows = await this.keys.find({ ownerId: new Types.ObjectId(actor.id) })
      .select("_id name prefix scopes expiresAt revokedAt lastUsedAt")
      .sort({createdAt:-1}).limit(100).lean();
    return rows.map(key => ({
      _id: key._id.toString(), name: key.name, prefix: key.prefix, scopes: key.scopes,
      expiresAt: key.expiresAt, revokedAt: key.revokedAt, lastUsedAt: key.lastUsedAt,
    }));
  }
  async revoke(id: string, actor: AuthUser) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException("Invalid key ID");
    const result = await this.keys.updateOne({ _id: new Types.ObjectId(id), ownerId: new Types.ObjectId(actor.id) }, { $set: { revokedAt: new Date() } });
    if (!result.matchedCount) throw new ForbiddenException();
    await this.audit.log({ actorId: actor.id, action: "external-api.key.revoke", targetId: id, sensitive: true });
    return { ok: true };
  }
  async authorize(secret: string | undefined, scope: Scope): Promise<AuthUser> {
    if (typeof secret !== "string" || !/^nmb_[A-Za-z0-9_-]{43}$/.test(secret)) throw new UnauthorizedException("Invalid API key");
    const key = await this.keys.findOne({ digest: hash(secret), revokedAt: null, expiresAt: { $gt: new Date() } });
    if (!key) throw new UnauthorizedException("Invalid or expired API key");
    if (!key.scopes.includes(scope)) throw new ForbiddenException("API key does not have the required scope");
    const owner = await this.users.findById(key.ownerId.toString());
    if (!owner || owner.suspended || owner.deletedAt || owner.mustChangePassword || !["owner","admin"].includes(owner.role) || await this.users.getTokenVersion(owner._id.toString()) !== key.tokenVersion) throw new UnauthorizedException("API key owner is no longer authorized");
    await this.keys.updateOne({ _id: key._id }, { $set: { lastUsedAt: new Date() } });
    return { id: owner._id.toString(), email: owner.email, username: owner.username, role: owner.role };
  }
}
@Controller("api-keys")
@Roles("owner","admin")
class KeyManagement {
  constructor(private readonly keys: ExternalKeys) {}
  @Get() list(@CurrentUser() actor: AuthUser) { return this.keys.list(actor); }
  @Post() create(@Body() body: Parameters<ExternalKeys["create"]>[0], @CurrentUser() actor: AuthUser) { return this.keys.create(body,actor); }
  @Delete(":id") revoke(@Param("id") id: string,@CurrentUser() actor: AuthUser) { return this.keys.revoke(id,actor); }
}
@Controller("external")
class ExternalController {
  constructor(private readonly keys: ExternalKeys, private readonly services: ServicesService, private readonly vms: VirtualizationService) {}
  @Public() @Get("services")
  async list(@Headers("x-nimbus-api-key") secret?: string) {
    const actor = await this.keys.authorize(secret,"services:read");
    const rows = await this.services.listFor(actor);
    return rows.map(s => ({ id: s._id, name:s.name,type:s.type,status:s.status,ramMb:s.ramMb,diskGb:s.diskGb,cpuPercent:s.cpuPercent,expiresAt:s.expiresAt }));
  }
  @Public() @Post("services/:id/power/:action")
  async power(@Headers("x-nimbus-api-key") secret: string | undefined,@Param("id") id: string,@Param("action") action: string) {
    const actor = await this.keys.authorize(secret,"services:power");
    if (!Types.ObjectId.isValid(id) || (action !== "start" && action !== "stop" && action !== "restart")) throw new BadRequestException("Unsupported service operation");
    const service = await this.services.power(id,action,actor);
    return { id: service._id, status:service.status };
  }
  @Public() @Get("virtual-machines")
  async virtualMachines(@Headers("x-nimbus-api-key") secret?: string) { return this.vms.list(await this.keys.authorize(secret,"virtual-machines:read")); }
}
@Module({ imports:[MongooseModule.forFeature([{name:ExternalKey.name,schema:ExternalKeySchema}]),ServicesModule,UsersModule,AuditModule,VirtualizationModule], controllers:[KeyManagement,ExternalController],providers:[ExternalKeys] })
export class ExternalApiModule {}
