"use client";

import { FormEvent, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { GlassCard, Toast, useToast } from "@/components/glass";

interface AllocationRow {
  _id: string;
  ip: string;
  hostname?: string;
  port: number;
  protocol: string;
  nodeId: { name?: string } | string;
  serviceId?: unknown;
  reserved: boolean;
}

export default function AdminNetwork() {
  const [rows, setRows] = useState<AllocationRow[]>([]);
  const [nodes, setNodes] = useState<{ _id: string; name: string; ip: string }[]>([]);
  const [ip, setIp] = useState("");
  const { show, node } = useToast();

  const load = async () => {
    try {
      const res = await api.get<{ items?: AllocationRow[] } | AllocationRow[]>("/allocations");
      setRows(Array.isArray(res) ? res : res.items ?? []);
    } catch (err) {
      show(err instanceof Error ? err.message : "Failed to load allocations", "err");
    }
  };

  useEffect(() => {
    void load();
    void api.get<{ _id: string; name: string; ip: string }[]>("/nodes").then(setNodes).catch(() => show("Could not load nodes", "err"));
  }, []);

  const allocate = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      await api.post("/allocations", {
        nodeId: f.get("nodeId"),
        ip: f.get("ip"),
        hostname: f.get("hostname"),
        port: Number(f.get("port")),
        protocol: f.get("protocol"),
      });
      show("Port allocated", "ok");
      void load();
    } catch (err) {
      show(err instanceof Error ? err.message : "Allocation failed", "err");
    }
  };

  const release = async (id: string) => {
    try {
      await api.del(`/allocations/${id}`);
      void load();
    } catch (err) {
      show(err instanceof Error ? err.message : "Release failed", "err");
    }
  };

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold">Allocations</h1>
        <p className="mt-1 text-sm text-muted">
          Create a port and optionally give it a public DNS hostname. The hostname is shown to customers instead of the raw IP.
        </p>
      </header>

      <GlassCard className="p-5">
        <details className="mb-4 rounded-xl border border-white/10 p-3 text-sm">
          <summary className="cursor-pointer font-medium">How to set up Minecraft allocations</summary>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-muted">
            <li>Choose the compute node that will run the game server and use its current public IPv4 address (not its private agent address).</li>
            <li>Choose one unused TCP port, such as 4001. Create one allocation per Java server. For a public game server, permit that game port in the node's cloud security group and host firewall. Keep agent port 7443 private to the panel.</li>
            <li>Configure a DNS hostname and enter it here. Minecraft customers see only that hostname and port, or a missing-hostname warning. DNS-only records expose the origin IP; use a compatible game proxy for DDoS protection.</li>
            <li>Click Allocate before assigning the Minecraft service on the same node. New supported Java Minecraft installations automatically lease a free TCP allocation. Check the server Overview for its address and port.</li>
          </ol>
          <p className="mt-3 text-xs text-muted">Creating an allocation does not create DNS records or firewall rules. Already installed servers may need a planned reinstall or migration to publish a new port; download a backup first.</p>
        </details>
        <form onSubmit={allocate} className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <div className="col-span-2 sm:col-span-1">
            <label className="label" htmlFor="a-node">Node</label>
            <select id="a-node" name="nodeId" required className="input" onChange={e => setIp(nodes.find(n => n._id === e.target.value)?.ip ?? "")}><option value="">Select node</option>{nodes.map(n => <option key={n._id} value={n._id}>{n.name}</option>)}</select>
          </div>
          <div>
            <label className="label" htmlFor="a-ip">IP</label>
            <input id="a-ip" name="ip" required className="input" placeholder="103.45.67.89" value={ip} onChange={e => setIp(e.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="a-port">Port</label>
            <input id="a-port" name="port" type="number" min={1024} max={65535} required className="input" />
          </div>
          <div>
            <label className="label" htmlFor="a-proto">Protocol</label>
            <select id="a-proto" name="protocol" className="input">
              <option value="tcp">TCP</option>
              <option value="udp">UDP</option>
            </select>
          </div>
          <div className="col-span-2"><label className="label" htmlFor="a-hostname">Public domain (optional)</label><input id="a-hostname" name="hostname" className="input" placeholder="play.example.com" /><p className="mt-1 text-xs text-muted">Required to display the Minecraft join address. Configure DNS separately; DNS alone does not hide the origin.</p></div>
          <div className="flex items-end">
            <button className="btn-primary w-full">Allocate</button>
          </div>
        </form>
      </GlassCard>

      <GlassCard className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-sm">
          <thead>
            <tr className="border-b border-white/10 text-left text-xs uppercase tracking-wider text-muted">
              <th className="px-5 py-3 font-medium">Address</th>
              <th className="px-5 py-3 font-medium">Node</th>
              <th className="px-5 py-3 font-medium">Protocol</th>
              <th className="px-5 py-3 font-medium">Assigned</th>
              <th className="px-5 py-3 text-right font-medium">Action</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r._id} className="border-b border-white/5 last:border-0">
                <td className="tnum px-5 py-3 font-mono">{r.hostname ?? r.ip}:{r.port}{r.hostname && <div className="text-xs text-muted">{r.ip}</div>}</td>
                <td className="px-5 py-3 text-muted">{typeof r.nodeId === "object" ? r.nodeId?.name : "—"}</td>
                <td className="px-5 py-3 uppercase text-xs">{r.protocol}</td>
                <td className="px-5 py-3 text-xs text-muted">{r.serviceId ? "in use" : "free"}</td>
                <td className="px-5 py-3 text-right">
                  <button className="btn-ghost !px-2.5 !py-1 text-xs" onClick={() => { const hostname = window.prompt("Public DNS hostname (empty removes alias)", r.hostname ?? ""); if (hostname !== null) void api.patch(`/allocations/${r._id}/hostname`, { hostname }).then(() => load()).catch(e => show(e.message, "err")); }}>Domain</button>
                  {!r.serviceId ? (
                    <button className="btn-ghost !px-2.5 !py-1 text-xs" onClick={() => void release(r._id)}>Release</button>
                  ) : null}
                </td>
              </tr>
            ))}
            {rows.length === 0 ? (
              <tr><td colSpan={5} className="px-5 py-10 text-center text-muted">No allocations yet</td></tr>
            ) : null}
          </tbody>
        </table>
      </GlassCard>

      {node}
    </div>
  );
}
