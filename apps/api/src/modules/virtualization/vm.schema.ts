import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Types } from "mongoose";

@Schema({ collection: "virtual_machines", timestamps: true })
export class VirtualMachine {
  @Prop({ required: true, unique: true }) vmid!: number;
  @Prop({ required: true }) node!: string;
  @Prop({ type: Types.ObjectId, index: true }) nativeNodeId?: Types.ObjectId;
  @Prop({ required: true }) name!: string;
  @Prop({ type: Types.ObjectId, required: true, index: true }) ownerId!: Types.ObjectId;
  @Prop({ required: true, enum: ["ready", "provisioning", "error"], default: "ready" }) state!: string;
  @Prop() task?: string;
  @Prop() taskNode?: string;
  @Prop() operation?: string;
  @Prop() replacementVmid?: number;
  @Prop({ type: [Number], default: [] }) retainedVms!: number[];
}
export const VirtualMachineSchema = SchemaFactory.createForClass(VirtualMachine);
