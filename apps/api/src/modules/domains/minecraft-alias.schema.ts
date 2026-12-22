import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { HydratedDocument, Types } from "mongoose";

@Schema({ collection: "minecraft_aliases", timestamps: true })
export class MinecraftAlias {
  @Prop({ type: Types.ObjectId, required: true, index: true }) ownerId!: Types.ObjectId;
  @Prop({ type: Types.ObjectId, required: true, index: true }) serviceId!: Types.ObjectId;
  @Prop({ type: Types.ObjectId, required: true, index: true }) allocationId!: Types.ObjectId;
  @Prop({ required: true }) slot!: number;
  @Prop({default: false}) singlePerService?: boolean;
  @Prop({ required: true, unique: true }) hostname!: string;
  @Prop({ required: true }) target!: string;
  @Prop({ required: true }) port!: number;
  @Prop({ required: true }) zoneId!: string;
  @Prop({ required: true, enum: ["creating", "active", "removing"], default: "creating" }) state!: string;
  @Prop({ type: Date }) leaseUntil?: Date;
  @Prop({ type: Date, default: () => new Date(0) }) lastCheckedAt!: Date;
  @Prop() createdAt!: Date;
}
export type MinecraftAliasDocument = HydratedDocument<MinecraftAlias>;
export const MinecraftAliasSchema = SchemaFactory.createForClass(MinecraftAlias);
MinecraftAliasSchema.index({ serviceId: 1, singlePerService: 1 }, { unique: true, partialFilterExpression: { singlePerService: true } });

