import { BadGatewayException, BadRequestException, Injectable, ServiceUnavailableException } from "@nestjs/common";
import { Agent } from "node:https";
import axios from "axios";

@Injectable()
export class ProxmoxClient {
  configured() { return Boolean(process.env.PROXMOX_URL && process.env.PROXMOX_API_TOKEN && process.env.PROXMOX_NODE); }
  connection() {
    if (!this.configured()) throw new ServiceUnavailableException("Proxmox is not configured");
    const url = new URL(process.env.PROXMOX_URL!);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new ServiceUnavailableException("PROXMOX_URL must be a trusted HTTPS origin");
    const node = process.env.PROXMOX_NODE!;
    if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/.test(node)) throw new ServiceUnavailableException("Invalid Proxmox node configuration");
    const ca = process.env.PROXMOX_CA_PEM?.replaceAll("\\n", "\n");
    return { origin: url.origin, node, authorization: "PVEAPIToken=" + process.env.PROXMOX_API_TOKEN, agent: new Agent({ rejectUnauthorized: true, ...(ca ? { ca } : {}) }) };
  }
  allowedTemplates(): number[] {
    return (process.env.PROXMOX_TEMPLATE_IDS ?? "").split(",").map(Number).filter(n => Number.isInteger(n) && n >= 100 && n <= 999999999);
  }
  async request<T>(method: "GET" | "POST" | "PUT", path: string, params?: Record<string, string | number>): Promise<T> {
    const c = this.connection();
    try {
      const response = await axios.request<{ data: T }>({ method, url: c.origin + "/api2/json" + path, headers: { Authorization: c.authorization }, httpsAgent: c.agent, timeout: 15_000, maxRedirects: 0, ...(method === "GET" ? { params } : { data: new URLSearchParams(Object.entries(params ?? {}).map(([k,v]) => [k,String(v)])), headers: { Authorization: c.authorization, "Content-Type": "application/x-www-form-urlencoded" } }) });
      return response.data.data;
    } catch { throw new BadGatewayException("Proxmox request failed; check cluster status, certificate and API permissions"); }
  }
  path(vmid: number, suffix = "") {
    if (!Number.isInteger(vmid) || vmid < 100 || vmid > 999999999) throw new BadRequestException("Invalid VM ID");
    return "/nodes/" + encodeURIComponent(this.connection().node) + "/qemu/" + vmid + suffix;
  }
  async taskStatus(node: string, upid: string) {
    if (node !== this.connection().node || !upid.startsWith("UPID:")) throw new BadRequestException("Invalid task");
    return this.request<{status: string; exitstatus?: string}>("GET", "/nodes/" + encodeURIComponent(node) + "/tasks/" + encodeURIComponent(upid) + "/status");
  }
}
