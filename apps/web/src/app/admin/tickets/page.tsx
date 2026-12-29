"use client";

import { confirmDeletion } from "@/components/action-confirmation";
import { FormEvent, useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { GlassCard, Modal, Toast, useToast } from "@/components/glass";

interface TicketRow {
  _id: string;
  subject: string;
  status: "open" | "in_progress" | "waiting" | "closed";
  priority: string;
  updatedAt: string;
  unread?: boolean;
  aiEnabled?: boolean;
  aiConsent?: boolean;
  handoffSummary?: string;
  customerArchived?: boolean;
  ownerId?: { username?: string; email?: string } | null;
}

interface Message {
  authorRole: string;
  body: string;
  at: string;
}

interface TicketDetail extends TicketRow {
  messages: Message[];
  readThrough?:string;
}

const STATUSES = ["open", "in_progress", "waiting", "closed"] as const;
const STATUS_LABELS: Record<string, string> = {
  open: "Open", in_progress: "In Progress", waiting: "Waiting", closed: "Closed",
};

export default function AdminTickets() {
  const [tickets, setTickets] = useState<TicketRow[] | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [sending,setSending]=useState(false);
  const { show, node } = useToast();

  const load = useCallback(async (silent=false) => {
    try {
      const res = await api.get<{ items?: TicketRow[] } | TicketRow[]>(`/tickets${statusFilter ? `?status=${statusFilter}` : ""}`);
      setTickets(Array.isArray(res) ? res : res.items ?? []);
    } catch (err) {
      if(!silent)show(err instanceof Error ? err.message : "Failed to load tickets", "err");
    }
  }, [statusFilter, show]);

  useEffect(() => {
    let active=true; let timer:ReturnType<typeof setTimeout>;
    const refresh=async()=>{if(!document.hidden) await load(true);if(active)timer=setTimeout(refresh,7000);};
    void load().finally(()=>{if(active)timer=setTimeout(refresh,7000);});return()=>{active=false;clearTimeout(timer);};
  }, [load]);
  const detailId=detail?._id;
  useEffect(()=>{
    if(!detailId)return;
    let active=true;let timer:ReturnType<typeof setTimeout>;
    const refresh=async()=>{try{if(!document.hidden){const row=await api.get<TicketDetail>(`/tickets/${detailId}`);if(active){setDetail(previous=>previous?._id===detailId&&Date.parse(row.updatedAt)>=Date.parse(previous.updatedAt)?row:previous);if(row.readThrough)await api.post(`/tickets/${detailId}/read`,{through:row.readThrough});}}}catch{}finally{if(active)timer=setTimeout(refresh,5000);}};
    timer=setTimeout(refresh,5000);return()=>{active=false;clearTimeout(timer);};
  },[detailId]);

  const openDetail = async (id: string) => {
    try {
      const row=await api.get<TicketDetail>(`/tickets/${id}`);setDetail(row);
      if(row.readThrough)await api.post(`/tickets/${id}/read`,{through:row.readThrough});void load(true);
    } catch (err) {
      show(err instanceof Error ? err.message : "Failed to load ticket", "err");
    }
  };

  const reply = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!detail) return;
    const form=e.currentTarget;
    const body = String(new FormData(form).get("body") ?? "").trim();
    if (!body||sending) return;
    setSending(true);
    try {
      setDetail(await api.post<TicketDetail>(`/tickets/${detail._id}/reply`, { body }));
      form.reset();
      show("Reply sent", "ok");
      void load();
    } catch (err) {
      show(err instanceof Error ? err.message : "Reply failed", "err");
    }finally{setSending(false);}
  };

  const deleteTicket = async (ticket: TicketRow) => {
    if (!await confirmDeletion(`Permanently delete ticket "${ticket.subject}"? This cannot be undone.`)) return;
    try {
      await api.del(`/tickets/${ticket._id}`);
      if (detail?._id === ticket._id) setDetail(null);
      show("Ticket deleted", "ok");
      void load();
    } catch (err) {
      show(err instanceof Error ? err.message : "Ticket deletion failed", "err");
    }
  };

  const setStatus = async (status: string) => {
    if (!detail) return;
    try {
      setDetail(await api.post<TicketDetail>(`/tickets/${detail._id}/status`, { status }));
      show(`Status: ${STATUS_LABELS[status]}`, "ok");
      void load();
    } catch (err) {
      show(err instanceof Error ? err.message : "Status change failed", "err");
    }
  };

  async function toggleAI(enabled:boolean){
    if(!detail||sending)return;setSending(true);
    try{setDetail(await api.post<TicketDetail>(`/tickets/${detail._id}/ai`,{enabled}));void load(true);}
    catch(e){show(e instanceof Error?e.message:"Could not update support mode","err");}
    finally{setSending(false);}
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Support Tickets</h1>
          <p className="mt-1 text-sm text-muted">Customer conversations, priorities and statuses.</p>
        </div>
        <select className="input max-w-40" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="Filter by status">
          <option value="">All statuses</option>
          {STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
        </select>
      </header>

      {tickets === null ? (
        <GlassCard className="p-10 text-center text-sm text-muted">Loading…</GlassCard>
      ) : tickets.length === 0 ? (
        <GlassCard className="p-10 text-center text-sm text-muted">No tickets match this filter.</GlassCard>
      ) : (
        <div className="space-y-3">
          {tickets.map((t) => (
            <GlassCard key={t._id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div>
                <p className="flex items-center gap-2 font-medium">{t.subject}{t.unread&&<span className="nimbus-ticket-alert" aria-label="Unread message">● New</span>}{t.customerArchived&&<span className="text-xs text-muted">Archived by customer</span>}</p>
                <p className="text-xs text-muted">
                  {typeof t.ownerId === "object" ? t.ownerId?.username ?? "unknown" : "unknown"} · {t.priority} · updated {new Date(t.updatedAt).toLocaleString()}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <span className="glass-soft rounded-lg px-2.5 py-1 text-xs">{STATUS_LABELS[t.status]}</span>
                <button className="btn-ghost nimbus-specular !px-3 !py-1.5 text-xs" onClick={() => void openDetail(t._id)}>Open</button>
                <button className="btn-danger nimbus-specular !px-3 !py-1.5 text-xs" onClick={() => void deleteTicket(t)}>Delete</button>
              </div>
            </GlassCard>
          ))}
        </div>
      )}

      <Modal open={detail !== null} title={detail?.subject ?? ""} onClose={() => setDetail(null)}>
        {detail ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {STATUSES.map((s) => (
                <button
                  key={s}
                  className={`btn-ghost !px-3 !py-1 text-xs ${detail.status === s ? "!bg-white/20" : ""}`}
                  onClick={() => void setStatus(s)}
                >
                  {STATUS_LABELS[s]}
                </button>
              ))}
            </div>
            <div className="glass-soft flex flex-wrap items-center justify-between gap-2 p-3"><span className="text-sm">{detail.aiEnabled?"AI handling ticket":"Human support"}</span><button className="btn-ghost nimbus-specular text-xs" disabled={sending||detail.status==="closed"||(!detail.aiEnabled&&!detail.aiConsent)} onClick={()=>void toggleAI(!detail.aiEnabled)}>{detail.aiEnabled?"Disable AI / take over":"Enable AI"}</button></div>
            {detail.handoffSummary&&<div className="glass-soft p-3"><p className="font-medium text-xs">Handoff summary</p><p className="mt-2 whitespace-pre-wrap text-xs">{detail.handoffSummary}</p></div>}
            <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
              {detail.messages.map((m, i) => (
                <div key={i} className={`glass-soft p-3 text-sm ${m.authorRole !== "customer" ? "border border-white/20" : ""}`}>
                  <p className="text-[10px] uppercase tracking-wider text-muted">
                    {m.authorRole === "ai" ? "Nimbus AI" : m.authorRole === "customer" ? "Customer" : "Support"} · {new Date(m.at).toLocaleString()}
                  </p>
                  <p className="mt-1 whitespace-pre-wrap">{m.body}</p>
                </div>
              ))}
            </div>
            <form onSubmit={reply} className="flex gap-2">
              <input name="body" required maxLength={4000} className="input" placeholder="Reply to customer…" aria-label="Staff reply" />
              <button className="btn-primary !px-4 text-xs" disabled={sending} type="submit">Send</button>
            </form>
          </div>
        ) : null}
      </Modal>

      {node}
    </div>
  );
}

