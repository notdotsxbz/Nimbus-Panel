"use client";
import { SlideAction } from "@/components/action-confirmation";
import { smartSearch } from "@nimbus/shared";
import { useDebouncedValue } from "@/lib/use-debounced-value";
import { SidebarNavLink, useNimbusMotion } from "@/components/react-bits-navigation";
import { HostingAssistant } from "@/components/hosting-assistant";
import { BrandName } from "@/components/branding";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { GlassCard } from "@/components/glass";
import { currentUser, logout, type SessionUser } from "@/lib/api";
import { useNimbusClient } from "@/lib/pwa";

export interface NavSection {
  title: string;
  items: { href: string; label: string; icon: string }[];
}

// Resolve the most specific matching route so Dashboard is never highlighted
// alongside a nested page, while service detail routes still select My Services.
export function activeNavHref(pathname: string, sections: NavSection[]) {
  return sections.flatMap(s => s.items).filter(i => pathname === i.href || pathname.startsWith(i.href + "/"))
    .sort((a,b) => b.href.length - a.href.length)[0]?.href;
}

function NavIcon({href}:{href:string}) {
  const key = href.split("/").pop() ?? "";
  const paths: Record<string,string> = {
    admin:"M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
    dashboard:"M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
    activity:"M3 12h4l3-7 4 14 3-7h4",
    users:"M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M10 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M20 21v-2a4 4 0 0 0-3-4",
    tickets:"M4 5h16v12H9l-5 4V5 M8 9h8 M8 13h5",
    support:"M4 5h16v12H9l-5 4V5 M8 9h8 M8 13h5",
    "virtual-machines":"M3 4h18v13H3z M8 21h8 M12 17v4",
    nodes:"M4 3h16v7H4z M4 14h16v7H4z M8 6.5h.01 M8 17.5h.01 M12 6.5h5 M12 17.5h5",
    network:"M3 7h17 M16 3l4 4-4 4 M21 17H4 M8 13l-4 4 4 4",
    services:"M12 3 3 8l9 5 9-5-9-5z M3 8v9l9 5 9-5V8 M12 13v9",
    software:"M8 6 3 12l5 6 M16 6l5 6-5 6 M14 4l-4 16",
    domains:"M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20 M2 12h20 M12 2c5 5 5 15 0 20 M12 2c-5 5-5 15 0 20",
    backups:"M4 5h16v15H4z M4 9h16 M12 11v6 M9 14l3 3 3-3",
    appearance:"M12 3a9 9 0 0 0 0 18V3z M12 3a9 9 0 0 1 0 18",
    "api-keys":"M15 3a6 6 0 0 0-5 9L3 19v2h3l2-2v-2h2l3-3a6 6 0 1 0 2-11z M17 7h.01",
    settings:"M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2",
    links:"M10 13a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-2 2 M14 11a4 4 0 0 0-6 0l-4 4a4 4 0 0 0 6 6l2-2",
    portal:"M4 4h16v16H4z M4 9h16 M9 9v11",
    account:"M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M4 21v-2a7 7 0 0 1 7-5h2a7 7 0 0 1 7 5v2",
    metrics:"M3 20V4 M3 20h18 M7 15l4-5 4 3 6-8",
  };
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={paths[key] ?? paths.dashboard}/></svg>;
}

export function Shell({
  sections,
  children,
}: {
  sections: NavSection[];
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const navMotion=useNimbusMotion();
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [maintenance,setMaintenance]=useState(false);
  useEffect(()=>{if(!user||["owner","admin"].includes(user.role))return;let active=true;let timer:ReturnType<typeof setTimeout>;const refresh=async()=>{try{const s=await api.get<{enabled:boolean}>("/maintenance");if(active)setMaintenance(s.enabled);}catch{}finally{if(active)timer=setTimeout(refresh,10000);}};void refresh();return()=>{active=false;clearTimeout(timer);};},[user]);
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const [unread, setUnread] = useState(0);
  const [ticketUnread,setTicketUnread]=useState(0);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifs, setNotifs] = useState<{ _id: string; title: string; body: string; readAt?: string; createdAt: string }[]>([]);
  const { lowBandwidth, toggleLowBandwidth } = useNimbusClient();

  useEffect(() => {
    const u = currentUser();
    if (!u) router.replace("/login");
    else {
      setUser(u);
      // Role-based route guard: customers never belong in the admin panel.
      // (The API enforces this server-side too — this only fixes the UX.)
      if (u.role === "customer" && pathname.startsWith("/admin")) {
        router.replace("/dashboard");
      }
    }
  }, [router, pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      }
      if (e.key === "Escape") { setPalette(false); setDrawer(false); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => setDrawer(false), [pathname]);

  // Notification bell — unread count polled lightly; details on open.
  const loadNotifs = useCallback(async () => {
    try {
      const res = await api.get<{ _id: string; title: string; body: string; readAt?: string; createdAt: string }[]>("/notifications");
      setNotifs(Array.isArray(res) ? res : []);
      const c = await api.get<{ count: number }>("/notifications/unread-count");
      setUnread(c.count);
      const t=await api.get<{count:number}>("/notifications/unread-tickets");setTicketUnread(t.count);
    } catch {
      /* notifications are non-critical */
    }
  }, []);
  useEffect(() => {
    void loadNotifs();
    const t = setInterval(() => { if(!document.hidden)void loadNotifs(); }, 7_000);
    return () => clearInterval(t);
  }, [loadNotifs]);

  const doLogout = async () => {
    await logout();
    router.replace("/login");
  };

  const activeHref = activeNavHref(pathname, sections);
  const sidebar = (
    <nav aria-label="Primary" className="nimbus-nav">
      <div className="nimbus-nav-brand">
        <Link href="/" className="flex items-center gap-2 text-lg font-semibold tracking-[0.22em]"><BrandName /></Link>
        <button className="btn-ghost !px-2 lg:hidden" onClick={()=>setDrawer(false)} aria-label="Close navigation">×</button>
      </div>
      <div className="nimbus-nav-scroll">
        {sections.map(section => (
          <div key={section.title} className="nimbus-nav-section">
            <p className="nimbus-nav-heading">{section.title}</p>
            <ul className="space-y-1">
              {section.items.map(item => {
                const active = activeHref === item.href;
                return <li key={item.href}><SidebarNavLink href={item.href} active={active} animated={navMotion} onClick={()=>setDrawer(false)}>
                  <span className="nimbus-nav-icon"><NavIcon href={item.href}/></span>
                  <span className="flex-1 truncate">{item.label}</span>
                  {ticketUnread>0&&["/admin/tickets","/dashboard/support"].includes(item.href)&&<span className="nimbus-ticket-alert" aria-label={ticketUnread+" unread tickets"}>{ticketUnread}</span>}
                  {active && <span className="nimbus-nav-indicator" aria-hidden="true"/>}
                </SidebarNavLink></li>;
              })}
            </ul>
          </div>
        ))}
      </div>
      <div className="nimbus-nav-footer">
        {user && <Link href="/account" className="nimbus-nav-profile"><span className="nimbus-nav-avatar">{user.username.slice(0,2).toUpperCase()}</span><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{user.username}</span><span className="block truncate text-xs opacity-65">{user.role}</span></span><span aria-hidden="true">›</span></Link>}
        <button onClick={toggleLowBandwidth} className="nimbus-nav-mode"><span>Low bandwidth</span><span className="nimbus-nav-toggle" data-on={lowBandwidth} aria-hidden="true"/><span className="sr-only">{lowBandwidth ? "On" : "Off"}</span></button>
        <a href="https://status.qubixhost.cyou/" className="block px-3 py-2 text-xs text-muted hover:text-current">Service status</a>
        <Link href="/terms" className="block px-3 py-2 text-xs text-muted hover:text-current">Terms and Conditions</Link>
        <SlideAction label="Sign out" busyLabel="Signing out…" onConfirm={doLogout} className="w-full text-xs" />
      </div>
    </nav>
  );

  if(maintenance&&user&&!["owner","admin"].includes(user.role))return <main className="min-h-dvh grid place-items-center p-8"><div className="glass-raised max-w-md p-8 text-center space-y-4"><h1 className="text-xl font-semibold">Scheduled maintenance</h1><p className="text-sm text-muted">Customer access is temporarily paused. This page will reopen automatically when maintenance ends.</p><SlideAction label="Sign out" busyLabel="Signing out…" onConfirm={doLogout} className="w-full" /></div></main>;
  return (
    <div className="min-h-dvh">
      {/* Desktop sidebar */}
      <aside className="nimbus-sidebar fixed inset-y-0 left-0 z-30 hidden w-64 lg:block">
        {sidebar}
      </aside>

      {/* Mobile drawer */}
      {drawer ? (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true">
          <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => setDrawer(false)} />
          <aside className="nimbus-sidebar nimbus-drawer absolute inset-y-0 left-0 w-72 max-w-[90vw]">{sidebar}</aside>
        </div>
      ) : null}

      <div className="lg:pl-64">
        {/* Top bar */}
        <header className="glass sticky top-0 z-20 flex items-center justify-between gap-3 rounded-none border-x-0 border-t-0 px-4 py-3">
          <div className="flex items-center gap-3">
            <button
              className="btn-ghost !px-2.5 lg:hidden"
              onClick={() => setDrawer(true)}
              aria-label="Open navigation"
            >
              ☰
            </button>
            <button
              onClick={() => setPalette(true)}
              className="btn-ghost hidden !justify-start !px-3 text-sm text-muted sm:flex sm:w-64"
            >
              <span aria-hidden>⌕</span> Search…
              <kbd className="ml-auto rounded border border-white/15 px-1.5 text-[10px]">Ctrl K</kbd>
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button
              className="btn-ghost relative !px-3"
              aria-label={`Notifications (${unread} unread)`}
              onClick={() => {
                setNotifOpen((o) => !o);
                if (!notifOpen) void loadNotifs();
              }}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="h-5 w-5"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></svg>
              {unread > 0 ? (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-err px-1 text-[10px] font-bold text-white">
                  {unread > 9 ? "9+" : unread}
                </span>
              ) : null}
            </button>
            {user&&<HostingAssistant/>}
            <Link href="/account" className="btn-ghost !px-3 text-xs">
              Account
            </Link>
          </div>
        </header>

        <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8">{children}</main>
      </div>

      {/* Notifications dropdown */}
      {notifOpen ? (
        <div className="fixed right-4 top-16 z-40 w-80 sm:right-8">
          <GlassCard raised className="animate-rise max-h-96 overflow-y-auto p-4">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-sm font-semibold">Notifications</p>
              <button
                className="btn-ghost !px-2 !py-0.5 text-[10px]"
                onClick={async () => {
                  await api.post("/notifications/read-all");
                  void loadNotifs();
                }}
              >
                Mark all read
              </button>
            </div>
            {notifs.length === 0 ? (
              <p className="py-6 text-center text-xs text-muted">No notifications yet.</p>
            ) : (
              <ul className="space-y-2">
                {notifs.map((n) => (
                  <li
                    key={n._id}
                    className={`glass-soft cursor-pointer p-3 text-xs ${n.readAt ? "opacity-60" : ""}`}
                    onClick={async () => {
                      if (!n.readAt) {
                        await api.post(`/notifications/${n._id}/read`);
                        void loadNotifs();
                      }
                    }}
                  >
                    <p className="font-medium">{n.title}</p>
                    <p className="mt-0.5 text-muted">{n.body}</p>
                    <p className="mt-1 text-[10px] text-muted">{new Date(n.createdAt).toLocaleString()}</p>
                  </li>
                ))}
              </ul>
            )}
          </GlassCard>
        </div>
      ) : null}

      {/* Command palette — searches the current nav scope */}
      {palette ? (
        <CommandPalette sections={sections} onClose={() => setPalette(false)} />
      ) : null}
    </div>
  );
}

function CommandPalette({ sections, onClose }: { sections: NavSection[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const router = useRouter();
  const debouncedQuery=useDebouncedValue(query);
  const results=useMemo(()=>smartSearch(sections.flatMap(s=>s.items),debouncedQuery,item=>[item.label,item.href]),[sections,debouncedQuery]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 p-4 pt-24 backdrop-blur-sm"
      onClick={(e) => e.target === e.currentTarget && onClose()}
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
    >
      <div className="glass-raised animate-rise w-full max-w-xl overflow-hidden">
        <input
          autoFocus
          value={query}
          maxLength={150}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search services, users, nodes, pages…"
          className="w-full border-b border-white/10 bg-transparent px-5 py-4 text-sm outline-none placeholder:text-neutral-500"
          aria-label="Search"
        />
        <ul className="max-h-80 overflow-y-auto p-2">
          {results.length === 0 ? (
            <li className="px-4 py-6 text-center text-sm text-muted">No matches</li>
          ) : (
            results.map((item) => (
              <li key={item.href}>
                <button
                  onClick={() => {
                    router.push(item.href);
                    onClose();
                  }}
                  className="flex w-full items-center gap-3 rounded-xl px-4 py-2.5 text-left text-sm hover:bg-white/10"
                >
                  <span className="nimbus-nav-icon"><NavIcon href={item.href}/></span>
                  {item.label}
                </button>
              </li>
            ))
          )}
        </ul>
      </div>
    </div>
  );
}
