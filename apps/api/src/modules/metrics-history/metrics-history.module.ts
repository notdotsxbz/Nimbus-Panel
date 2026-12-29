import { Module, Controller, Get, Query, Param, Injectable, OnModuleInit, OnModuleDestroy, BadRequestException } from "@nestjs/common";
import { MongooseModule, Prop, Schema, SchemaFactory, InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Service, ServiceSchema } from "../services/service.schema";
import { ServicesService,serviceRuntimeStatus } from "../services/services.service";
import { planExpired } from "../services/plan-clock";
import { resourceWarnings } from "../operations/operations-rules";
import { NotificationsModule } from "../notifications/notifications.module";
import { NotificationsService } from "../notifications/notifications.service";
import { ServicesModule } from "../services/services.module";
import { NodesModule } from "../nodes/nodes.module";
import { NodesService } from "../nodes/nodes.service";
import { CurrentUser, type AuthUser } from "../../common/auth.decorators";
@Schema({collection:"service_metric_samples"})
class Sample {
  @Prop({type:Types.ObjectId,required:true,index:true}) serviceId!: Types.ObjectId;
  @Prop({required:true}) at!: Date;
  @Prop() cpuPercent?: number;
  @Prop() memoryBytes?: number;
  @Prop() diskBytes?: number;
  @Prop() networkRxBytes?: number;
  @Prop() networkTxBytes?: number;
  @Prop() running?: boolean;
}
const SampleSchema=SchemaFactory.createForClass(Sample);
SampleSchema.index({at:1},{expireAfterSeconds:30*86400});
SampleSchema.index({serviceId:1,at:1},{unique:true});
function sizeBytes(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^([0-9.]+)\s*(B|kB|KB|MB|GB|TB|KiB|MiB|GiB|TiB)$/.exec(value.trim().split("/")[0].trim());
  if (!match) return undefined;
  const unit=match[2], exponent=["k","m","g","t"].indexOf(unit[0].toLowerCase())+1;
  const size = +match[1] * (unit.includes("i") ? 1024 : 1000) ** exponent;
  return Number.isFinite(size) && size >= 0 ? Math.round(size) : undefined;
}
@Injectable()
class History implements OnModuleInit,OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running=false;
  private cursor?: Types.ObjectId;
  constructor(@InjectModel(Sample.name) private readonly samples: Model<Sample>, @InjectModel(Service.name) private readonly services: Model<Service>, private readonly nodes: NodesService, private readonly access: ServicesService,private readonly notifications:NotificationsService){}
  onModuleInit(){ this.timer=setInterval(()=>void this.collect(),60000);this.timer.unref?.(); }
  onModuleDestroy(){if(this.timer)clearInterval(this.timer);}
  async collect(){
    if(this.running)return;this.running=true;
    try {
      const rows=await this.services.find({containerId:{$exists:true,$ne:""},status:{$ne:"suspended"},...(this.cursor?{_id:{$gt:this.cursor}}:{})}).sort({_id:1}).limit(20).lean();
      this.cursor=rows.length===20?rows[rows.length-1]._id:undefined;
      const at=new Date(Math.floor(Date.now()/60000)*60000);
      for(let i=0;i<rows.length;i+=4) await Promise.allSettled(rows.slice(i,i+4).map(async service=>{
        const node=await this.nodes.get(service.nodeId.toString());
        if(!node.online||node.status!=="active"||node.maintenanceMode||!node.lastHeartbeatAt||Date.now()-new Date(node.lastHeartbeatAt).getTime()>60000)return;
        const metric=await this.nodes.agentCall(node,`/services/${service._id}/metrics`,undefined,"GET",12000);
        const cpu=typeof metric?.cpu==="string"?Number(metric.cpu.replace("%","")):NaN;
        const network=typeof metric?.network==="string"?metric.network.split("/"):[];
        const data={networkRxBytes:network.length===2?sizeBytes(network[0]):undefined,networkTxBytes:network.length===2?sizeBytes(network[1]):undefined,cpuPercent:Number.isFinite(cpu)&&cpu>=0?cpu:undefined,memoryBytes:sizeBytes(metric?.memory),diskBytes:typeof metric?.diskBytes==="number"&&metric.diskBytes>=0?metric.diskBytes:undefined,running:typeof metric?.running==="boolean"?metric.running:undefined};
        if(Object.values(data).every(v=>v===undefined))return;
        await this.samples.updateOne({serviceId:service._id,at},{$setOnInsert:data},{upsert:true});
        if(service.subscriptionStatus!=="active"||service.deletionPending||planExpired(service))return;
        if(service.resourceAlertsEnabled){
          const warnings=resourceWarnings(data,service);
          if(warnings.length){
            const now=new Date();
            const claim=await this.services.updateOne({_id:service._id,ownerId:service.ownerId,resourceAlertsEnabled:true,deletionPending:{$ne:true},$or:[{resourceAlertLastAt:null},{resourceAlertLastAt:{$lte:new Date(now.getTime()-2*3600000)}}]},{$set:{resourceAlertLastAt:now}});
            if(claim.modifiedCount)await this.notifications.notify(String(service.ownerId),"service","Resource usage warning",service.name+": "+warnings.join(", ")+" of allocated capacity.");
          }
        }
        if(service.crashProtectionEnabled&&service.status==="online"&&data.running===false&&serviceRuntimeStatus(service,node)==="offline"&&!service.installationQueuedAt&&!service.replacementAllocationId){
          const previous=await this.samples.findOne({serviceId:service._id,at:{$lt:at,$gte:new Date(at.getTime()-10*60000)}}).sort({at:-1}).lean();
          if(previous?.running!==false)return;
          const now=new Date();
          const claim=await this.services.updateOne({_id:service._id,ownerId:service.ownerId,status:"online",subscriptionStatus:"active",deletionPending:{$ne:true},installationQueuedAt:null,crashProtectionEnabled:true,$and:[{$or:[{crashRecoveryAttempts:{$lt:3}},{crashRecoveryAttempts:{$exists:false}}]},{$or:[{crashRecoveryLastAt:null},{crashRecoveryLastAt:{$lte:new Date(now.getTime()-5*60000)}}]}]},{$inc:{crashRecoveryAttempts:1},$set:{crashRecoveryLastAt:now}});
          if(!claim.modifiedCount)return;
          const actor={id:String(service.ownerId),role:"customer",email:"",username:""} as AuthUser;
          try{await this.access.power(String(service._id),"start",actor,true);await this.notifications.notify(actor.id,"service","Crash recovery attempted",service.name+" was restarted after two stopped observations.");}
          catch{await this.notifications.notify(actor.id,"service","Crash recovery failed",service.name+" could not be restarted. Check Smart Diagnostics.");}
        }
      }));
    }catch(error){ console.error("Metrics collection failed",error instanceof Error?error.message:"unknown"); }finally{this.running=false;}
  }
  async get(id:string,hours:number,actor:AuthUser){
    if(![1,6,24,168,720].includes(hours))throw new BadRequestException("Unsupported history range");
    const service=await this.access.get(id,actor);
    const since=new Date(Date.now()-hours*3600000);
    const bucketMs=Math.max(60000,Math.ceil(hours*60/240)*60000);
    return this.samples.aggregate([{$match:{serviceId:service._id,at:{$gte:since}}},{$sort:{at:1}},{$group:{_id:{$subtract:[{$toLong:"$at"},{$mod:[{$toLong:"$at"},bucketMs]}]},cpuPercent:{$avg:"$cpuPercent"},memoryBytes:{$avg:"$memoryBytes"},diskBytes:{$avg:"$diskBytes"},networkRxBytes:{$last:"$networkRxBytes"},networkTxBytes:{$last:"$networkTxBytes"},samples:{$sum:1}}},{$sort:{_id:1}},{$project:{_id:0,time:"$_id",cpuPercent:1,memoryBytes:1,diskBytes:1,networkRxBytes:1,networkTxBytes:1,samples:1}}]);
  }
}
@Controller("metrics-history")
class HistoryController{
  constructor(private readonly history:History){}
  @Get(":id") get(@Param("id") id:string,@Query("hours") hours:string="24",@CurrentUser() actor:AuthUser){return this.history.get(id,Number(hours),actor);}
}
@Module({imports:[MongooseModule.forFeature([{name:Sample.name,schema:SampleSchema},{name:Service.name,schema:ServiceSchema}]),NodesModule,ServicesModule,NotificationsModule],controllers:[HistoryController],providers:[History]})
export class MetricsHistoryModule{}
