import { BadGatewayException, BadRequestException, ConflictException, Injectable, OnModuleInit, ServiceUnavailableException } from "@nestjs/common";
import { Agent } from "node:https";
import axios from "axios";
import { IntegrationsService } from "../integrations/integrations.service";
import { X509Certificate } from "node:crypto";
type Provider = { origin:string; node:string; token:string; ca:string; templates:number[] };
type Template = { vmid:number; name?:string; template?:number };

@Injectable()
export class ProxmoxClient implements OnModuleInit {
  private saved: Provider | null = null;
  private saving = false;
  constructor(private readonly integrations: IntegrationsService) {}
  async onModuleInit() { this.saved = await this.integrations.readProxmoxSettings(); }
  private environment(): Provider | null {
    if (!process.env.PROXMOX_URL || !process.env.PROXMOX_API_TOKEN || !process.env.PROXMOX_NODE) return null;
    return { origin: process.env.PROXMOX_URL, node: process.env.PROXMOX_NODE, token: process.env.PROXMOX_API_TOKEN, ca: process.env.PROXMOX_CA_PEM?.replaceAll("\\n", "\n") ?? "", templates: (process.env.PROXMOX_TEMPLATE_IDS ?? "").split(",").map(Number).filter(n => Number.isInteger(n) && n >= 100 && n <= 999999999) };
  }
  private provider() { return this.saved ?? this.environment(); }
  configured() { return Boolean(this.provider()); }
  private validate(value: Provider) {
    let url: URL;
    try { url = new URL(value.origin); } catch { throw new BadRequestException("Enter a valid Proxmox HTTPS origin"); }
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new BadRequestException("Proxmox URL must be a trusted HTTPS origin");
    if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(value.node)) throw new BadRequestException("Invalid Proxmox node name");
    if (!/^[^\s=]+![^\s=]+=[^\s=]+$/.test(value.token) || value.token.length > 4096) throw new BadRequestException("Use user@realm!tokenid=secret");
    if (value.ca) { try { new X509Certificate(value.ca); } catch { throw new BadRequestException("Invalid Proxmox CA certificate"); } }
    return { ...value, origin: url.origin };
  }
  connection(value = this.provider()) {
    if (!value) throw new ServiceUnavailableException("Proxmox is not configured");
    const v = this.validate(value);
    return { origin: v.origin, node: v.node, authorization: "PVEAPIToken=" + v.token, agent: new Agent({ rejectUnauthorized: true, ...(v.ca ? { ca: v.ca } : {}) }) };
  }
  allowedNode(node: unknown): string {
    const primary=this.provider()?.node;
    const approved=[primary,...(process.env.PROXMOX_ALLOWED_NODES??"").split(",").map(n=>n.trim())];
    if(typeof node!=="string"||!/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(node)||!approved.includes(node)) throw new BadRequestException("Unapproved Proxmox node");
    return node;
  }
  async availableNodes() {
    if(!this.configured()) return [];
    const rows=await this.request<Array<{node:string;status:string}>>("GET","/nodes");
    return rows.filter(row=>{try{return row.status==="online"&&this.allowedNode(row.node)===row.node;}catch{return false;}}).map(row=>({node:row.node}));
  }
  async requireOnlineNode(node: unknown) {
    const selected=this.allowedNode(node??this.connection().node);
    if(!(await this.availableNodes()).some(row=>row.node===selected))throw new ServiceUnavailableException("Selected Proxmox node is offline or inaccessible");
    return selected;
  }
  allowedTemplates(): number[] { return this.provider()?.templates ?? []; }
  status() {
    const v = this.provider();
    return { configured: Boolean(v), origin: v?.origin ?? "", node: v?.node ?? "", templates: v?.templates ?? [], stored: Boolean(this.saved), customCa: Boolean(v?.ca) };
  }
  async templates(value = this.provider()) {
    if (!value) throw new ServiceUnavailableException("Proxmox is not configured");
    const rows = await this.request<Template[]>("GET", "/nodes/" + encodeURIComponent(value.node) + "/qemu", undefined, value);
    if (!Array.isArray(rows)) throw new BadGatewayException("Invalid Proxmox template response");
    return rows.filter(row => row.template === 1 && Number.isInteger(row.vmid) && row.vmid >= 100).map(row => ({ vmid:row.vmid, name:row.name || "Template "+row.vmid }));
  }
  async configure(input: Partial<Provider>, actorId: string, hasExistingVms: boolean) {
    if (this.saving) throw new ConflictException("Another provider update is in progress");
    this.saving = true;
    try {
      const old = this.provider();
      if (!old && hasExistingVms) throw new ConflictException("Existing VM assignments require provider reconciliation before configuring a node");
      if (typeof input.origin !== "string" || typeof input.node !== "string" || typeof input.token !== "string" || typeof input.ca !== "string" || input.ca.length > 32000 || !Array.isArray(input.templates) || input.templates.length > 500 || input.templates.some(n=>!Number.isInteger(n)||n<100||n>999999999)) throw new BadRequestException("Invalid provider settings");
      const next = this.validate({ origin:input.origin, node:input.node, token:input.token || old?.token || "", ca:input.ca || old?.ca || "", templates:[...new Set(input.templates)] });
      if (old && (new URL(old.origin).origin !== next.origin || old.node !== next.node)) throw new ConflictException("Provider address and node are fixed to protect existing VM assignments");
      const available = await this.templates(next);
      if (next.templates.some(id=>!available.some(t=>t.vmid===id))) throw new BadRequestException("Select only actual QEMU templates on this node");
      await this.integrations.saveProxmoxSettings(next, actorId);
      this.saved = next;
      return {...this.status(), available};
    } finally { this.saving = false; }
  }
  async request<T>(method: "GET" | "POST" | "PUT", path: string, params?: Record<string, string | number>, provider?: Provider): Promise<T> {
    const c = this.connection(provider);
    try {
      const response = await axios.request<{ data: T }>({ method, url: c.origin + "/api2/json" + path, headers: { Authorization: c.authorization }, httpsAgent: c.agent, timeout: 15_000, maxRedirects: 0, proxy: false, ...(method === "GET" ? { params } : { data: new URLSearchParams(Object.entries(params ?? {}).map(([k,v]) => [k,String(v)])), headers: { Authorization: c.authorization, "Content-Type": "application/x-www-form-urlencoded" } }) });
      return response.data.data;
    } catch { throw new BadGatewayException("Proxmox request failed; check cluster status, certificate and API permissions"); }
  }
  path(vmid: number, suffix = "", node = this.connection().node) {
    if (!Number.isInteger(vmid) || vmid < 100 || vmid > 999999999) throw new BadRequestException("Invalid VM ID");
    return "/nodes/" + encodeURIComponent(this.allowedNode(node)) + "/qemu/" + vmid + suffix;
  }
  async taskStatus(node: string, upid: string) {
    if (this.allowedNode(node) !== node || !upid.startsWith("UPID:")) throw new BadRequestException("Invalid task");
    return this.request<{status: string; exitstatus?: string}>("GET", "/nodes/" + encodeURIComponent(node) + "/tasks/" + encodeURIComponent(upid) + "/status");
  }
}
