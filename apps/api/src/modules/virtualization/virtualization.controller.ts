import { Body, Controller, Get, Param, Patch, Post, Query } from "@nestjs/common";
import { CurrentUser, Roles, type AuthUser } from "../../common/auth.decorators";
import { VirtualizationService } from "./virtualization.service";
@Controller("virtual-machines")
export class VirtualizationController {
  constructor(private readonly vm: VirtualizationService) {}
  @Get() list(@CurrentUser() actor: AuthUser) { return this.vm.list(actor); }
  @Get("provider") @Roles("owner","admin") provider() { return this.vm.status(); }
  @Post("provider") @Roles("owner") configure(@Body() body: Parameters<VirtualizationService["configure"]>[0], @CurrentUser() actor: AuthUser) { return this.vm.configure(body,actor); }
  @Get("provider/nodes") @Roles("owner","admin") providerNodes(){return this.vm.providerNodes();}
  @Get("native/nodes") @Roles("owner","admin") nativeNodes(){return this.vm.nativeNodes();}
  @Post("native/clone") @Roles("owner","admin") nativeClone(@Body() body: Parameters<VirtualizationService["nativeClone"]>[0],@CurrentUser() actor:AuthUser){return this.vm.nativeClone(body,actor);}
  @Get("provider/templates") @Roles("owner","admin") templates() { return this.vm.templates(); }
  @Post("attach") @Roles("owner","admin") attach(@Body() dto: Parameters<VirtualizationService["attach"]>[0], @CurrentUser() actor: AuthUser) { return this.vm.attach(dto,actor); }
  @Post("clone") @Roles("owner","admin") clone(@Body() dto: Parameters<VirtualizationService["clone"]>[0], @CurrentUser() actor: AuthUser) { return this.vm.clone(dto,actor); }
  @Post(":id/native/confirm-guest") @Roles("owner","admin") confirmGuest(@Param("id") id:string,@Body() body:{guestSetupConfirmed:boolean},@CurrentUser() actor:AuthUser){return this.vm.confirmNativeGuest(id,body,actor);}
  @Get(":id") detail(@Param("id") id: string, @CurrentUser() actor: AuthUser) { return this.vm.inspect(id,actor); }
  @Get(":id/history") history(@Param("id") id: string, @Query("timeframe") timeframe: string = "day", @CurrentUser() actor: AuthUser) { return this.vm.history(id,timeframe,actor); }
  @Post(":id/power/:action") power(@Param("id") id: string,@Param("action") action: string,@CurrentUser() actor: AuthUser) { return this.vm.power(id,action,actor); }
  @Patch(":id/hardware") @Roles("owner","admin") hardware(@Param("id") id: string,@Body() dto: Parameters<VirtualizationService["hardware"]>[1], @CurrentUser() actor: AuthUser) { return this.vm.hardware(id,dto,actor); }
  @Post(":id/replacement") @Roles("owner","admin") replacement(@Param("id") id: string,@Body() dto: Parameters<VirtualizationService["replacement"]>[1], @CurrentUser() actor: AuthUser) { return this.vm.replacement(id,dto,actor); }
}
