"use client";

import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { loadGoogleIdentity, retryGoogleLoad } from "@/lib/google-identity";

type Status = "loading" | "ready" | "unconfigured" | "error";

function transient(error: unknown) {
  return error instanceof ApiError && (error.status === 0 || error.status >= 500);
}

export function GoogleAuthButton({ onCredential, disabled = false, text = "continue_with" }: {
  onCredential: (credential: string) => void | Promise<void>;
  disabled?: boolean;
  text?: "continue_with" | "signup_with";
}) {
  const target = useRef<HTMLDivElement>(null);
  const latest = useRef(onCredential);
  latest.current = onCredential;
  const blocked = useRef(disabled);
  blocked.current = disabled;
  const [status, setStatus] = useState<Status>("loading");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    let checkTimer: ReturnType<typeof setTimeout> | undefined;
    // The target is mounted on the first render, before either async load.
    // No renderButton call can race React's conditional client-id state.
    const container = target.current;
    if (!container) return;
    container.replaceChildren();
    setStatus("loading");
    const setup = async () => {
      try {
        const config = await retryGoogleLoad(
          () => api.get<{ googleClientId?: string }>("/auth/firebase-config"),
          transient,
          () => active,
        );
        if (!active) return;
        if (!config.googleClientId) { setStatus("unconfigured"); return; }

        const google = await retryGoogleLoad(loadGoogleIdentity, () => true, () => active, [500]);
        if (!active || target.current !== container) return;
        google.accounts.id.initialize({
          client_id: config.googleClientId,
          callback: response => {
            if (active && !blocked.current && response.credential) void latest.current(response.credential);
          },
        });
        google.accounts.id.renderButton(container, {
          theme: "filled_black",
          size: "large",
          shape: "rectangular",
          text,
          width: Math.max(200, Math.min(300, Math.floor(container.clientWidth || 300))),
        });
        const deadline = Date.now() + 5000;
        const check = () => {
          if (!active) return;
          // Do not leave an unexplained blank slot if GIS did not mount the button.
          if (container.childElementCount > 0) { setStatus("ready"); return; }
          if (Date.now() >= deadline) { setStatus("error"); return; }
          checkTimer = setTimeout(check, 100);
        };
        check();
      } catch (error) {
        if (!active) return;
        if (error instanceof ApiError && error.status === 400 && error.message === "Firebase web configuration is not connected") {
          setStatus("unconfigured");
        } else {
          setStatus("error");
        }
      }
    };
    void setup();
    return () => {
      active = false;
      clearTimeout(checkTimer);
      container.replaceChildren();
    };
  }, [attempt, text]);

  // Keep the ref mounted even when Google is explicitly unconfigured so a
  // later retry or route remount never depends on a not-yet-created element.
  return <div hidden={status === "unconfigured"} className={status === "unconfigured" ? "hidden" : "space-y-3"}>
    <div className="flex items-center gap-3 text-xs text-muted"><span className="h-px flex-1 bg-white/10"/>or<span className="h-px flex-1 bg-white/10"/></div>
    <div className="relative min-h-10">
      <div ref={target} inert={disabled || status !== "ready"} className={`${status === "error" ? "hidden" : "flex"} min-h-10 w-full justify-center ${disabled ? "pointer-events-none opacity-50" : ""}`}/>
      {status === "loading" && <div role="status" className="absolute inset-0 grid place-items-center rounded-lg border border-white/10 bg-black text-xs text-muted">Loading Google sign-in…</div>}
      {status === "error" && <div role="status" className="text-center text-xs text-muted">
        Google sign-in is temporarily unavailable. <button type="button" className="underline underline-offset-4 text-current" onClick={() => { setStatus("loading"); setAttempt(n => n + 1); }}>Retry Google</button>
      </div>}
    </div>
  </div>;
}
