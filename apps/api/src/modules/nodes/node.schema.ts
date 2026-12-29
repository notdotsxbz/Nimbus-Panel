import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument } from "mongoose";
import type { NodeHeartbeat } from "@nimbus/shared";

@Schema({ collection: "nodes", timestamps: true })
export class Node {
  @Prop({ required: true, unique: true }) name!: string;
  @Prop({ required: true }) ip!: string;
  @Prop() gameIngressHostname?: string; // administrator-provisioned TCP NLB; no protection claim
  @Prop() autoPublicIpSync?: boolean; // explicit opt-in; legacy managed pools retain their prior behavior
  @Prop() agentPrivateIp?: string; // optional RFC1918 control-plane address; never a customer allocation
  @Prop({ enum: ["aws", "vps"], default: "vps" }) provider!: string;
  @Prop({ default: 22 }) sshPort!: number;
  @Prop({ default: "root" }) sshUsername!: string;
  @Prop() sshKeyFingerprint?: string; // never store raw private keys on the control plane
  @Prop() os?: string; // admin-registered OS label
  @Prop() detectedOs?: string; // reported by the authenticated node agent
  @Prop() osVersion?: string;
  @Prop() architecture?: string; // amd64 | arm64 | ...
  @Prop() location?: string;
  @Prop({ required: true }) agentUrl!: string; // https://node-ip:7443
  @Prop({ select: false }) enrollmentJtiHash?: string;
  @Prop({ select: false, type: Date }) enrollmentExpiresAt?: Date;
  @Prop({ select: false }) agentTokenHash?: string; // HMAC of per-node credential
  @Prop({ select: false }) agentTokenEncrypted?: string; // AES-GCM encrypted credential for control-plane to agent calls
  @Prop({ required: true }) cpuCores!: number;
  @Prop({ required: true }) ramTotalMb!: number;
  @Prop({ required: true }) diskTotalGb!: number;
  @Prop({ default: false }) online!: boolean;
  @Prop() lastHeartbeatAt?: Date;
  // Interface-typed embedded document — mongoose needs the explicit raw type.
  @Prop({ type: Object }) lastHeartbeat?: NodeHeartbeat;
  @Prop({ type: Date, index: true }) recycledAt?: Date;
  @Prop() agentTargetCommit?: string;
  @Prop({type:Date}) agentTargetSetAt?: Date;
  @Prop({ default: false }) maintenanceMode!: boolean;
  @Prop({ default: "active" }) status!: "enrolling" | "active" | "maintenance" | "retired";
  @Prop({ type: [String], default: [] }) tags!: string[];
  @Prop() createdAt!: Date;
  @Prop() updatedAt!: Date;
}

export type NodeDocument = HydratedDocument<Node>;
export const NodeSchema = SchemaFactory.createForClass(Node);
NodeSchema.index({ online: 1 });
NodeSchema.index({ status: 1 });


