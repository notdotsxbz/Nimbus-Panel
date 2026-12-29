import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, Types } from "mongoose";
import type { ServiceStatus, ServiceType } from "@nimbus/shared";

@Schema({ collection: "services", timestamps: true })
export class Service {
  @Prop({ required: true }) name!: string;
  @Prop({ required: true, index: true }) type!: ServiceType;
  @Prop({ required: true, enum: [
    "online", "offline", "starting", "stopping", "restarting",
    "installing", "updating", "suspended", "error",
  ], default: "installing" })
  status!: ServiceStatus;
  @Prop({ type: Types.ObjectId, ref: "User", required: true, index: true }) ownerId!: Types.ObjectId;
  @Prop({ type: Types.ObjectId, ref: "Node", required: true, index: true }) nodeId!: Types.ObjectId;
  @Prop() containerId?: string;
  @Prop({ default: false }) containerAbsentVerified?: boolean;
  @Prop({ type: Date }) installationQueuedAt?: Date;
  @Prop({ type: Date }) installationLeaseUntil?: Date;
  @Prop() reinstallationRequested?: boolean;
  @Prop() replacementAllocationId?: string;
  @Prop({ type: Object }) installationOperation?: { id: Types.ObjectId; softwareId: Types.ObjectId; versionId: Types.ObjectId; requestedBy: Types.ObjectId };
  @Prop({ default: false }) deletionPending?: boolean;
  @Prop({ type: Date }) deletionRequestedAt?: Date;
  @Prop() deletionRequestedBy?: string;
  @Prop({ enum: ["expiry", "manual"] }) deletionReason?: "expiry" | "manual";
  @Prop({ type: Date }) deletionNextAttemptAt?: Date;
  @Prop({ type: Date }) deletionLeaseUntil?: Date;
  @Prop({ default: 0 }) deletionAttempts?: number;
  @Prop() deletionError?: string;
  @Prop({ type: Date }) deletionVerifiedAt?: Date;
  // Retention state is independent from the irreversible deletion queue.
  @Prop({ type: Date, index: true }) recycledAt?: Date;
  @Prop({type:Types.ObjectId,index:true}) migrationTargetId?:Types.ObjectId;
  @Prop({type:Date}) migrationStartedAt?:Date;
  @Prop({type:Types.ObjectId}) migrationSourceNodeId?:Types.ObjectId;
  @Prop({type:Date}) migrationLeaseUntil?:Date;
  @Prop() recycledBy?: string;
  @Prop({ type: Date, index: true }) expiryGraceUntil?: Date;
  @Prop({ type: Date }) retentionStopLeaseUntil?: Date;
  @Prop({ type: Date }) retentionStopVerifiedAt?: Date;
  @Prop() retentionError?: string;
  @Prop({ required: true }) cpuPercent!: number;
  @Prop({ required: true }) ramMb!: number;
  @Prop({ required: true }) diskGb!: number;
  @Prop({ default: 1 }) swapMb!: number;
  @Prop() dockerImage!: string;
  @Prop({ type: [String], default: [] }) startupCommand!: string[];
  @Prop({ type: Map, of: String, default: {} }) envVars!: Map<string, string>; // encrypted at rest by field-level hook
  @Prop() software?: string; // paper, vanilla, nodejs20, python312, …
  @Prop() softwareVersion?: string;
  @Prop() versionProbe?: string;
  @Prop() expectedVersion?: string;
  @Prop() primaryAllocationId?: string;
  @Prop() subdomain?: string;
  @Prop({default:false}) minecraftAddressPending?: boolean;
  @Prop() minecraftAddressError?: string;
  @Prop({type:Date}) minecraftAddressCheckedAt?: Date;
  @Prop({type:[{_id:false,userId:{type:Types.ObjectId,required:true},permissions:{type:[String],required:true}}],default:[]})
  delegates!: {userId:Types.ObjectId;permissions:string[]}[];
  @Prop() customDomain?: string;
  @Prop() minecraftAliasId?: string;
  @Prop() expiresAt?: Date;
  /** While paused, expiresAt is the frozen deadline relative to this instant. */
  @Prop({type:Date}) expiryPausedAt?: Date;
  @Prop({type:Date}) expiryResumedAt?: Date;
  @Prop({ default: "active" }) subscriptionStatus!: "active" | "expired" | "suspended";
  @Prop({ type: Map, of: String, default: {} }) recoveryPolicy!: Map<string, string>;
  @Prop({default:false}) crashProtectionEnabled?:boolean;
  @Prop({default:false}) resourceAlertsEnabled?:boolean;
  @Prop({default:0}) crashRecoveryAttempts?:number;
  @Prop({type:Date}) crashRecoveryLastAt?:Date;
  @Prop({type:Date}) resourceAlertLastAt?:Date;
  @Prop({ default: 0 }) crashCount!: number;
  @Prop() lastCrashAt?: Date;
  @Prop({ type: [{ at: Date, action: String, ok: Boolean, detail: String }] })
  activity!: { at: Date; action: string; ok: boolean; detail?: string }[];
  @Prop() createdAt!: Date;
  @Prop() updatedAt!: Date;
}

export type ServiceDocument = HydratedDocument<Service>;
export const ServiceSchema = SchemaFactory.createForClass(Service);
ServiceSchema.index({ ownerId: 1, type: 1 });
// No TTL index: expiry must use the verified node deletion queue before releasing allocations.
ServiceSchema.index({ expiresAt: 1 });
ServiceSchema.index({ nodeId:1, expiryPausedAt:1, expiresAt:1 });
ServiceSchema.index({ deletionPending: 1, deletionNextAttemptAt: 1, deletionLeaseUntil: 1 });

ServiceSchema.index({ installationQueuedAt: 1, installationLeaseUntil: 1, status: 1 });
