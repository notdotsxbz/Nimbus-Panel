import { Module, Controller, Get, Query, Param, Injectable, OnModuleInit, OnModuleDestroy, BadRequestException } from "@nestjs/common";
import { MongooseModule, Prop, Schema, SchemaFactory, InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { Service, ServiceSchema } from "../services/service.schema";
import { ServicesService } from "../services/services.service";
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
  constructor(@InjectModel(Sample.name) private readonly samples: Model<Sample>, @InjectModel(Service.name) private readonly services: Model<Service>, private readonly nodes: NodesService, private readonly access: ServicesService){}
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
        if(!node.online)return;
        const metric=await this.nodes.agentCall(node,`/services/${service._id}/metrics`,undefined,"GET",12000);
        const cpu=typeof metric?.cpu==="string"?Number(metric.cpu.replace("%","")):NaN;
        const data={cpuPercent:Number.isFinite(cpu)&&cpu>=0?cpu:undefined,memoryBytes:sizeBytes(metric?.memory),diskBytes:typeof metric?.diskBytes==="number"&&metric.diskBytes>=0?metric.diskBytes:undefined,running:typeof metric?.running==="boolean"?metric.running:undefined};
        if(Object.values(data).every(v=>v===undefined))return;
        await this.samples.updateOne({serviceId:service._id,at},{$setOnInsert:data},{upsert:true});
      }));
    }catch(error){ console.error("Metrics collection failed",error instanceof Error?error.message:"unknown"); }finally{this.running=false;}
  }
  async get(id:string,hours:number,actor:AuthUser){
    if(![1,6,24,168,720].includes(hours))throw new BadRequestException("Unsupported history range");
    const service=await this.access.get(id,actor);
    const since=new Date(Date.now()-hours*3600000);
    const bucketMs=Math.max(60000,Math.ceil(hours*60/240)*60000);
    return this.samples.aggregate([{$match:{serviceId:service._id,at:{$gte:since}}},{$group:{_id:{$subtract:[{$toLong:"$at"},{$mod:[{$toLong:"$at"},bucketMs]}]},cpuPercent:{$avg:"$cpuPercent"},memoryBytes:{$avg:"$memoryBytes"},diskBytes:{$avg:"$diskBytes"},samples:{$sum:1}}},{$sort:{_id:1}},{$project:{_id:0,time:"$_id",cpuPercent:1,memoryBytes:1,diskBytes:1,samples:1}}]);
  }
}
@Controller("metrics-history")
class HistoryController{
  constructor(private readonly history:History){}
  @Get(":id") get(@Param("id") id:string,@Query("hours") hours:string="24",@CurrentUser() actor:AuthUser){return this.history.get(id,Number(hours),actor);}
}
@Module({imports:[MongooseModule.forFeature([{name:Sample.name,schema:SampleSchema},{name:Service.name,schema:ServiceSchema}]),NodesModule,ServicesModule],controllers:[HistoryController],providers:[History]})
export class MetricsHistoryModule{}
