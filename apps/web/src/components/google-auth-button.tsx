"use client";

import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { loadGoogleIdentity, retryGoogleLoad, type GoogleIdentity } from "@/lib/google-identity";

type Status = "loading" | "configured" | "unconfigured" | "error";
type RenderStatus = "waiting" | "rendering" | "ready" | "error";

function transient(error: unknown) {
  return error instanceof ApiError && (error.status === 0 || error.status >= 500);
}

export function GoogleAuthButton({ onCredential, disabled = false, disabledReason, text = "continue_with" }: {
  onCredential: (credential: string) => void | Promise<void>;
  disabled?: boolean;
  disabledReason?: string;
  text?: "continue_with" | "signup_with";
}) {
  const target = useRef<HTMLDivElement>(null);
  const latest = useRef(onCredential);
  latest.current = onCredential;
  const blocked = useRef(disabled);
  blocked.current = disabled;
  const [status, setStatus] = useState<Status>("loading");
  const [provider, setProvider] = useState<{ google: GoogleIdentity; clientId: string } | null>(null);
  const [renderStatus, setRenderStatus] = useState<RenderStatus>("waiting");
  const [attempt, setAttempt] = useState(0);

  // Load configuration and the script independently of CAPTCHA/terms state.
  // The provider is stored only in memory; no credentials or tokens are cached.
  useEffect(() => {
    let active = true;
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
        if (!active) return;
        setProvider({ google, clientId: config.googleClientId });
        setStatus("configured");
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
    return () => { active = false; };
  }, [attempt]);

  // GIS must initialize inside a committed, visible, non-inert target.
  // In particular, login starts disabled until CAPTCHA and terms are ready.
  // Do not render an interactive Google iframe into a disabled ancestor.
  useEffect(() => {
    if (!provider || disabled) { setRenderStatus("waiting"); return; }
    const container = target.current;
    if (!container) { setRenderStatus("error"); return; }
    let active = true;
    let checkTimer: ReturnType<typeof setTimeout> | undefined;
    container.replaceChildren();
    setRenderStatus("rendering");
    try {
      provider.google.accounts.id.initialize({
        client_id: provider.clientId,
        callback: response => {
          if (active && !blocked.current && response.credential) void latest.current(response.credential);
        },
      });
      provider.google.accounts.id.renderButton(container, {
        theme: "filled_black",
        size: "large",
        shape: "rectangular",
        text,
        width: Math.max(160, Math.min(300, Math.floor(container.clientWidth || 300))),
      });
      const deadline = Date.now() + 5000;
      const check = () => {
        if (!active || target.current !== container) return;
        // A wrapper alone is insufficient; wait for the actual editable/focusable control.
        const control = container.querySelector("iframe, button, [role='button']");
        const bounds = control?.getBoundingClientRect();
        if (bounds && bounds.width > 0 && bounds.height > 0) { setRenderStatus("ready"); return; }
        if (Date.now() >= deadline) { setRenderStatus("error"); return; }
        checkTimer = setTimeout(check, 100);
      };
      check();
    } catch {
      setRenderStatus("error");
    }
    return () => {
      active = false;
      clearTimeout(checkTimer);
      container.replaceChildren();
    };
  }, [provider, disabled, text]);

  const retry = () => {
    setProvider(null);setStatus("loading");setRenderStatus("waiting");setAttempt(n => n + 1);
  };
  const label = text === "signup_with" ? "Sign up with Google" : "Continue with Google";
  const unavailable = status === "error" || status === "unconfigured" || (!disabled && renderStatus === "error");
  return <div className="space-y-3">
    <div className="flex items-center gap-3 text-xs text-muted"><span className="h-px flex-1 bg-white/10"/>or<span className="h-px flex-1 bg-white/10"/></div>
    <div className="relative min-h-10">
      {provider && !disabled && <div ref={target} className="flex min-h-10 w-full justify-center"/>}
      {(!provider || disabled || renderStatus !== "ready") && <div className={provider && !disabled ? "absolute inset-0" : ""}>
        <button type="button" disabled className="flex min-h-10 w-full items-center justify-center rounded-lg border border-white/15 bg-black px-3 text-sm font-medium text-white disabled:opacity-70">{label}</button>
      </div>}
    </div>
    {unavailable ? <p role="status" className="text-center text-xs text-muted">
      {status === "unconfigured" ? "Google sign-in isn't configured." : "Google sign-in is temporarily unavailable."} <button type="button" className="underline underline-offset-4 text-current" onClick={retry}>Retry Google</button>
    </p> : disabled ? <p className="text-center text-xs text-muted">{disabledReason || "Complete the required security checks to continue."}</p>
      : status === "loading" || renderStatus !== "ready" ? <p role="status" className="text-center text-xs text-muted">Loading Google sign-in…</p> : null}
  </div>;
}
