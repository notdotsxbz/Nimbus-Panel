import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model, Types } from "mongoose";
import { AuthUser, isStaffRole } from "../../common/auth.decorators";
import { AuditService } from "../audit/audit.service";
import { UsersService } from "../users/users.service";
import { VirtualMachine } from "./vm.schema";
import { ProxmoxClient } from "./proxmox.client";

type VMStatus = { status?: string; cpu?: number; mem?: number; maxmem?: number; disk?: number; maxdisk?: number; uptime?: number };
type Config = { name?: string; template?: number; cores?: number; sockets?: number; memory?: number; maxdisk?: number; bios?: string; machine?: string; [key: string]: unknown };
@Injectable()
export class VirtualizationService {
  constructor(@InjectModel(VirtualMachine.name) private readonly vms: Model<VirtualMachine>, private readonly pve: ProxmoxClient, private readonly users: UsersService, private readonly audit: AuditService) {}
  status() { return this.pve.status(); }
  templates() { return this.pve.templates(); }
  async configure(body: Parameters<ProxmoxClient["configure"]>[0], actor: AuthUser) {
    const result = await this.pve.configure(body, actor.id, Boolean(await this.vms.exists({})));
    await this.audit.log({actorId:actor.id,action:"vm.provider.configure",sensitive:true});
    return result;
  }
  async owned(id: string, actor: AuthUser) {
    if (!Types.ObjectId.isValid(id)) throw new NotFoundException("VM not found");
    const vm = await this.vms.findById(id);
    if (!vm) throw new NotFoundException("VM not found");
    if (!isStaffRole(actor.role) && vm.ownerId.toString() !== actor.id) throw new ForbiddenException();
    if (vm.node !== this.pve.connection().node) throw new ConflictException("Configured Proxmox node changed; administrator must reconcile this VM");
    return vm;
  }
  async list(actor: AuthUser) {
    const rows = await this.vms.find(isStaffRole(actor.role) ? {} : { ownerId: new Types.ObjectId(actor.id) }).limit(200).lean();
    return rows.map(vm => ({ _id: vm._id, name: vm.name, vmid: vm.vmid, state: vm.state, node: vm.node, ...(isStaffRole(actor.role) ? { ownerId: vm.ownerId, retainedVms: vm.retainedVms } : {}) }));
  }
  async inspect(id: string, actor: AuthUser): Promise<{ _id: Types.ObjectId; name: string; vmid: number; state: string; pending: boolean; status: VMStatus | null; hardware: { cores: number; sockets: number; memory?: number; bios?: string; machine?: string } | null }> {
    const vm = await this.owned(id, actor);
    if (vm.task) {
      const task = await this.pve.taskStatus(vm.taskNode!, vm.task);
      if (task.status === "stopped") {
        // Update only the task we observed; never finalize twice.
        const set: Record<string, unknown> = { state: task.exitstatus === "OK" ? "ready" : "error" };
        if (vm.operation === "replacement" && task.exitstatus === "OK" && vm.replacementVmid) {
          const prior = await this.pve.request<Config>("GET",this.pve.path(vm.vmid,"/config"));
          await this.pve.request("PUT", this.pve.path(vm.replacementVmid,"/config"), {cores:prior.cores??1,sockets:prior.sockets??1,memory:prior.memory??1024});
          set.vmid = vm.replacementVmid;
        }
        await this.vms.updateOne({ _id: vm._id, task: vm.task }, { $set: set, $unset: { task: "", taskNode: "", operation: "", replacementVmid: "" }, ...(vm.operation === "replacement" && task.exitstatus === "OK" ? { $addToSet: { retainedVms: vm.vmid } } : {}) });
        return this.inspect(id, actor);
      }
    }
    const status = vm.state === "ready" ? await this.pve.request<VMStatus>("GET", this.pve.path(vm.vmid, "/status/current")) : null;
    const c = vm.state === "ready" ? await this.pve.request<Config>("GET", this.pve.path(vm.vmid, "/config")) : null;
    return { _id: vm._id, name: vm.name, vmid: vm.vmid, state: vm.state, pending: Boolean(vm.task), status, hardware: c ? { cores: c.cores ?? 1, sockets: c.sockets ?? 1, memory: c.memory, bios: c.bios, machine: c.machine } : null };
  }
  private async owner(id: string) {
    if (!Types.ObjectId.isValid(id)) throw new BadRequestException("Select a valid owner");
    const user = await this.users.findById(id);
    if (!user || user.role !== "customer" || user.suspended || user.deletedAt) throw new BadRequestException("Select an active customer");
    return user._id;
  }
  private validName(name: unknown) {
    if (typeof name !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(name)) throw new BadRequestException("VM name must use letters, digits and hyphens");
    return name;
  }
  private validTemplate(vmid: number) {
    if (!this.pve.allowedTemplates().includes(vmid)) throw new BadRequestException("Template is not approved by the administrator");
    return this.pve.request<Config>("GET", this.pve.path(vmid, "/config")).then(config => { if (config.template !== 1) throw new BadRequestException("Source is not a VM template"); });
  }
  private validId(vmid: unknown): number {
    if (typeof vmid !== "number" || !Number.isInteger(vmid) || vmid < 100 || vmid > 999999999) throw new BadRequestException("Invalid VM ID");
    return vmid;
  }
  async attach(body: { vmid: number; ownerId: string }, actor: AuthUser) {
    const vmid = this.validId(body.vmid);
    if (this.pve.allowedTemplates().includes(vmid)) throw new BadRequestException("Cannot assign a template");
    const ownerId = await this.owner(body.ownerId);
    const config = await this.pve.request<Config>("GET", this.pve.path(vmid, "/config"));
    if (config.template) throw new BadRequestException("Cannot assign a template");
    const existing = await this.vms.findOne({ $or: [{ vmid }, { replacementVmid: vmid }, { retainedVms: vmid }] });
    if (existing) throw new ConflictException("VM is already managed or retained");
    const vm = await this.vms.create({ vmid, node: this.pve.connection().node, ownerId, name: config.name || "vm-" + vmid, state: "ready" });
    await this.audit.log({ actorId: actor.id, action: "vm.attach", targetId: vm._id.toString(), sensitive: true });
    return { id: vm._id };
  }
  async clone(body: { templateId: number; vmid: number; ownerId: string; name: string }, actor: AuthUser) {
    const name = this.validName(body.name);
    const vmid = this.validId(body.vmid);
    const ownerId = await this.owner(body.ownerId);
    await this.validTemplate(body.templateId);
    if (this.pve.allowedTemplates().includes(vmid) || await this.vms.exists({ $or: [{ vmid }, { replacementVmid: vmid }, { retainedVms: vmid }] })) throw new ConflictException("VM ID is in use");
    const vm = await this.vms.create({ name, vmid, ownerId, node: this.pve.connection().node, state: "provisioning", operation: "clone" });
    try {
      const task = await this.pve.request<string>("POST", this.pve.path(body.templateId, "/clone"), { newid: vmid, name, full: 1 });
      if (!task?.startsWith("UPID:")) throw new Error("Missing task");
      await this.vms.updateOne({ _id: vm._id }, { $set: { task, taskNode: vm.node } });
    } catch { await this.vms.updateOne({ _id: vm._id }, { $set: { state: "error" } }); throw new BadRequestException("Clone not confirmed. Inspect Proxmox before retrying; the reserved VM ID has been retained."); }
    await this.audit.log({ actorId: actor.id, action: "vm.clone", targetId: vm._id.toString(), sensitive: true });
    return { id: vm._id, state: "provisioning" };
  }
  async power(id: string, action: string, actor: AuthUser) {
    if (!["start","shutdown","reboot"].includes(action)) throw new BadRequestException("Unsupported power operation");
    const vm = await this.owned(id, actor);
    if (vm.state !== "ready" || vm.task) throw new ConflictException("VM operation pending");
    const task = await this.pve.request<string>("POST", this.pve.path(vm.vmid, "/status/" + action));
    await this.audit.log({ actorId: actor.id, action: "vm." + action, targetId: id, sensitive: true });
    return { task, accepted: true };
  }
  async hardware(id: string, body: { cores: number; memory: number }, actor: AuthUser) {
    if (!Number.isInteger(body.cores) || body.cores < 1 || body.cores > 64 || !Number.isInteger(body.memory) || body.memory < 512 || body.memory > 262144) throw new BadRequestException("Invalid CPU or RAM limit");
    const vm = await this.owned(id, actor);
    if (vm.state !== "ready" || vm.task) throw new ConflictException("VM operation pending");
    const current = await this.pve.request<VMStatus>("GET", this.pve.path(vm.vmid, "/status/current"));
    if (current.status !== "stopped") throw new ConflictException("Shut down the VM before editing hardware");
    await this.pve.request("PUT", this.pve.path(vm.vmid, "/config"), { cores: body.cores, memory: body.memory });
    await this.audit.log({ actorId: actor.id, action: "vm.hardware", targetId: id, sensitive: true });
    return { accepted: true };
  }
  async replacement(id: string, body: { templateId: number; newVmid: number; confirmedVmid: number }, actor: AuthUser) {
    const vm = await this.owned(id, actor);
    if (vm.state !== "ready" || vm.task || body.confirmedVmid !== vm.vmid) throw new ConflictException("Confirm the stopped VM ID before replacing its OS");
    const newVmid = this.validId(body.newVmid);
    await this.validTemplate(body.templateId);
    if (this.pve.allowedTemplates().includes(newVmid) || await this.vms.exists({ $or: [{ vmid: newVmid }, { replacementVmid: newVmid }, { retainedVms: newVmid }] })) throw new ConflictException("Replacement VM ID is in use");
    const current = await this.pve.request<VMStatus>("GET", this.pve.path(vm.vmid, "/status/current"));
    if (current.status !== "stopped") throw new ConflictException("Shut down the old VM first");
    const lock = await this.vms.updateOne({ _id: vm._id, state: "ready", task: null }, { $set: { state: "provisioning", operation: "replacement", replacementVmid: newVmid } });
    if (!lock.modifiedCount) throw new ConflictException("VM state changed");
    try {
      const task = await this.pve.request<string>("POST", this.pve.path(body.templateId, "/clone"), { newid: newVmid, name: this.validName(vm.name), full: 1 });
      if (!task?.startsWith("UPID:")) throw new Error("Missing task");
      await this.vms.updateOne({ _id: vm._id }, { $set: { task, taskNode: vm.node } });
    } catch { await this.vms.updateOne({ _id: vm._id }, { $set: { state: "error" } }); throw new BadRequestException("Replacement not confirmed; the original VM is untouched. Administrator must reconcile the reserved ID."); }
    await this.audit.log({ actorId: actor.id, action: "vm.replacement", targetId: id, sensitive: true });
    return { accepted: true, oldVmid: vm.vmid, newVmid };
  }
  async history(id: string, timeframe: string, actor: AuthUser) {
    if (!["hour","day","week","month","year"].includes(timeframe)) throw new BadRequestException("Unsupported timeframe");
    const vm = await this.owned(id, actor);
    if (vm.state !== "ready") return [];
    const rows = await this.pve.request<Array<{time: number; cpu?: number; mem?: number; maxmem?: number; netin?: number; netout?: number; diskread?: number; diskwrite?: number}>>("GET", this.pve.path(vm.vmid, "/rrddata"), { timeframe, cf: "AVERAGE" });
    return rows.map(({time,cpu,mem,maxmem,netin,netout,diskread,diskwrite}) => ({time,cpu,mem,maxmem,netin,netout,diskread,diskwrite}));
  }
}
