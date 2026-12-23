"use client";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";

type Turnstile = {
  render: (element: HTMLElement, options: Record<string, unknown>) => string;
  remove: (id: string) => void;
};
const widget = () => (window as Window & { turnstile?: Turnstile }).turnstile;

export function Captcha({ action, onToken, attempt, siteKey }: { action: "login" | "register" | "captcha-settings" | "under-attack"; onToken: (token: string | undefined) => void; attempt: number; siteKey?: string }) {
  const target = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const callback = useRef(onToken);
  callback.current = onToken;
  useEffect(() => {
    let live = true, id: string | undefined, timer: ReturnType<typeof setTimeout> | undefined;
    callback.current(undefined);
    setError("");
    const fail = (message: string) => { if (live) { callback.current(undefined); setError(message); } };
    const load = async () => {
      try {
        const config = siteKey ? {enabled:true,siteKey} : await api.get<{enabled:boolean;siteKey:string}>("/auth/captcha");
        if (!live) return;
        if (!config.enabled) { callback.current(""); return; }
        const src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        if (!widget() && !document.querySelector(`script[src="${src}"]`)) {
          const script = document.createElement("script"); script.src = src; script.async = true; script.defer = true; document.head.appendChild(script);
        }
        const deadline = Date.now() + 12000;
        const render = () => {
          if (!live) return;
          const ts = widget();
          if (!ts || !target.current) {
            if (Date.now() > deadline) { fail("Security challenge could not load. Refresh or check your connection."); return; }
            timer = setTimeout(render, 150); return;
          }
          try { id = ts.render(target.current, {
            sitekey: config.siteKey, action, theme: "dark", size: "flexible",
            callback: (token: string) => { if (live) { setError(""); callback.current(token); } },
            "expired-callback": () => fail("Security challenge expired. Complete it again."),
            "error-callback": () => fail("Security challenge failed. Please try again."),
          }); } catch { fail("Security challenge could not start."); }
        };
        render();
      } catch { fail("Security verification unavailable. Try again."); }
    };
    void load();
    return () => { live = false; clearTimeout(timer); if (id) widget()?.remove(id); };
  }, [action, attempt, siteKey]);
  return <div><div ref={target} />{error && <p role="alert" className="text-xs text-amber-300">{error}</p>}</div>;
}
