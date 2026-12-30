import { Injectable, Controller, Post, Param, ForbiddenException, ConflictException, BadGatewayException } from "@nestjs/common";
import { WebSocketGateway, OnGatewayConnection } from "@nestjs/websockets";
import { randomBytes } from "node:crypto";
import { JwtService } from "@nestjs/jwt";
import type { IncomingMessage } from "node:http";
import WebSocket from "ws";
import { CurrentUser, type AuthUser } from "../../common/auth.decorators";
import { env } from "../../config/env";
import { JWT_COOKIE } from "../../common/constants";
import { VirtualizationService } from "./virtualization.service";
import { ProxmoxClient } from "./proxmox.client";
import { ProtectionService } from "../protection/protection.module";
import { UsersService } from "../users/users.service";

@Injectable()
export class VmConsoleTickets {
  private readonly pending = new Map<string,{userId:string;vmId:string;port:number;ticket:string;vmid:number;expires:number}>();
  constructor(private readonly vms:VirtualizationService,private readonly pve:ProxmoxClient){}
  async issue(id:string,actor:AuthUser){
    const vm=await this.vms.owned(id,actor);
    if(vm.nativeNodeId) throw new ConflictException("Native KVM console is managed on the node");
    if(vm.state!=="ready"||vm.task)throw new ConflictException("VM not ready");
    for(const [key,value] of this.pending)if(value.expires<Date.now()||value.userId===actor.id)this.pending.delete(key);
    if(this.pending.size>=100)throw new ConflictException("Too many pending console sessions");
    const result=await this.pve.request<{port:string|number;ticket:string;password?:string}>("POST",this.pve.path(vm.vmid,"/vncproxy",vm.node),{websocket:1});
    const port=Number(result.port);
    if(!Number.isInteger(port)||port<5900||port>5999||typeof result.ticket!=="string"||!result.ticket)throw new BadGatewayException("Proxmox did not return a console ticket");
    const nonce=randomBytes(32).toString("base64url");
    this.pending.set(nonce,{userId:actor.id,vmId:id,port,ticket:result.ticket,vmid:vm.vmid,expires:Date.now()+10000});
    return {nonce,password:result.password??result.ticket};
  }
  take(nonce:string,userId:string){
    const value=this.pending.get(nonce);
    if(!value||value.userId!==userId||value.expires<Date.now())throw new ForbiddenException("Console ticket expired");
    this.pending.delete(nonce);
    return value;
  }
}
@Controller("virtual-machines")
export class VmConsoleController{
  constructor(private readonly tickets:VmConsoleTickets){}
  @Post(":id/console") issue(@Param("id") id:string,@CurrentUser() actor:AuthUser){return this.tickets.issue(id,actor);}
}
@WebSocketGateway({path:"/api/v1/vm-console",maxPayload:4*1024*1024})
export class VmConsoleGateway implements OnGatewayConnection {
  private active=new Map<string,WebSocket>();
  constructor(private readonly jwt:JwtService,private readonly tickets:VmConsoleTickets,private readonly users:UsersService,private readonly vms:VirtualizationService,private readonly pve:ProxmoxClient,private readonly protection:ProtectionService){}
  async handleConnection(client:WebSocket,req:IncomingMessage){
    client.on("error",()=>client.close());
    try{
      if(!await this.protection.allowed(req.headers.cookie))throw new Error("Security verification required");
      if(req.headers.origin!==new URL(env.webUrl).origin)throw new Error("Origin rejected");
      const match=(req.headers.cookie??"").match(new RegExp("(?:^|;\\s*)"+JWT_COOKIE+"=([^;]+)"));
      if(!match)throw new Error("Missing session");
      const payload=await this.jwt.verifyAsync<{sub:string;tokenVersion?:number}>(decodeURIComponent(match[1]),{secret:env.jwtSecret});
      const user=await this.users.findById(payload.sub);
      const valid=async()=>{const current=await this.users.findById(payload.sub);return Boolean(await this.protection.allowed(req.headers.cookie)&&current&&!current.suspended&&!current.deletedAt&&await this.users.getTokenVersion(payload.sub)===(payload.tokenVersion??0));};
      if(!user||!await valid())throw new Error("Session revoked");
      const nonce=new URL(req.url??"/","http://local").searchParams.get("nonce")??"";
      const ticket=this.tickets.take(nonce,user._id.toString());
      const actor:AuthUser={id:user._id.toString(),role:user.role,email:user.email,username:user.username};
      const vm=await this.vms.owned(ticket.vmId,actor);
      if(vm.nativeNodeId) throw new Error("Unsupported console provider");
      if(vm.vmid!==ticket.vmid||vm.state!=="ready"||vm.task)throw new Error("VM changed");
      const old=this.active.get(actor.id);if(old)old.close(1000,"Replaced by new console");
      this.active.set(actor.id,client);
      const cfg=this.pve.connection();
      const target=new URL(cfg.origin+ "/api2/json"+this.pve.path(vm.vmid,"/vncwebsocket",vm.node));
      target.protocol="wss:";target.searchParams.set("port",String(ticket.port));target.searchParams.set("vncticket",ticket.ticket);
      const upstream=new WebSocket(target,"binary",{headers:{Authorization:cfg.authorization},agent:cfg.agent,handshakeTimeout:8000,maxPayload:4*1024*1024,followRedirects:false});
      let cleaned=false;
      const cleanup=()=>{if(cleaned)return;cleaned=true;clearInterval(check);clearTimeout(deadline);if(this.active.get(actor.id)===client)this.active.delete(actor.id);if(client.readyState===WebSocket.OPEN)client.close();upstream.terminate();};
      const check=setInterval(()=>{void valid().then(ok=>{if(!ok)cleanup();}).catch(cleanup);},10000);
      const deadline=setTimeout(cleanup,15*60000);
      client.on("close",cleanup);client.on("error",cleanup);upstream.on("close",cleanup);upstream.on("error",cleanup);
      const transfer=(from:WebSocket,to:WebSocket)=>from.on("message",(data,isBinary)=>{if(to.readyState!==WebSocket.OPEN||to.bufferedAmount>8*1024*1024){cleanup();return;}to.send(data,{binary:isBinary},err=>{if(err)cleanup();});});
      transfer(upstream,client);transfer(client,upstream);
    }catch{client.close(1008,"Console authorization failed");}
  }
}

