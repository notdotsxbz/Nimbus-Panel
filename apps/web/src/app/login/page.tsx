"use client";
import { useDiscordOtpVerification } from "@/components/email-otp-verification";
import { AuthArtwork, TermsConsent, usePortalContent, termsReady } from "@/components/portal-content";
import { Captcha } from "@/components/captcha";
import { BrandName } from "@/components/branding";

import { FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, firebaseGoogleRegister, firebaseLogin } from "@/lib/api";

type GoogleIdentity = {
  accounts: {
    id: {
      initialize: (options: {
        client_id: string;
        callback: (response: { credential: string }) => void;
      }) => void;
      renderButton: (element: HTMLElement, options: Record<string, unknown>) => void;
    };
  };
};

export default function LoginPage() {
  const router = useRouter();
  const {verifyEmailOtp:verifyDiscordOtp,dialog:discordOtpDialog}=useDiscordOtpVerification();
  const inFlight=useRef(false);
  const {content,error:termsError}=usePortalContent();
  const [accepted,setAccepted]=useState<string>();
  const consent=useRef<string|undefined>(undefined);
  const allowed=useRef(false); allowed.current=termsReady(content,accepted); consent.current=accepted;
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const captcha = useRef<string | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const onCaptcha = (token: string | undefined) => { captcha.current = token; setReady(token !== undefined); };
  const [maintenance,setMaintenance]=useState(false);
  useEffect(()=>{let active=true;let timer:ReturnType<typeof setTimeout>;const load=async()=>{try{const s=await api.get<{enabled:boolean}>("/maintenance");if(active)setMaintenance(s.enabled);}catch{}finally{if(active)timer=setTimeout(load,15000);}};void load();return()=>{active=false;clearTimeout(timer);};},[]);
  const [googleClientId, setGoogleClientId] = useState("");

  useEffect(() => {
    let active = true;
    let script: HTMLScriptElement | null = null;

    const setupGoogle = (clientId: string) => {
      const google = (window as Window & { google?: GoogleIdentity }).google;
      const target = document.getElementById("google-signin");
      if (!active || !google || !target) return;

      google.accounts.id.initialize({
        client_id: clientId,
        callback: async (response) => {
          if (!response.credential||inFlight.current) return;
          if (!allowed.current) { setError("Please accept the terms first."); return; }
          if (captcha.current === undefined) { setError("Complete security verification first."); return; }
          inFlight.current=true;setBusy(true);
          setError(null);
          try {
            const session = await firebaseGoogleRegister(response.credential, undefined, undefined, captcha.current, consent.current,verifyDiscordOtp);
            router.replace(session.redirect);
          } catch (err) {
            setError(err instanceof Error ? err.message : "Google sign-in failed");
            inFlight.current=false;setBusy(false); setAttempt(n => n + 1);
          }
        },
      });
      google.accounts.id.renderButton(target, {
        theme: "filled_black",
        size: "large",
        shape: "rectangular",
        text: "continue_with",
        width: 300,
      });
    };

    api.get<{ googleClientId?: string }>("/auth/firebase-config")
      .then((config) => {
        if (!active || !config.googleClientId) return;
        setGoogleClientId(config.googleClientId);
        const existing = (window as Window & { google?: GoogleIdentity }).google;
        if (existing) {
          setupGoogle(config.googleClientId);
          return;
        }
        script = document.createElement("script");
        script.src = "https://accounts.google.com/gsi/client";
        script.async = true;
        script.onload = () => setupGoogle(config.googleClientId!);
        script.onerror = () => {
          if (active) setError("Google sign-in could not be loaded. Please try again.");
        };
        document.head.appendChild(script);
      })
      .catch(() => undefined);

    return () => {
      active = false;
      if (script?.parentNode) script.parentNode.removeChild(script);
    };
  }, [router,verifyDiscordOtp]);

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (captcha.current === undefined || !allowed.current || inFlight.current) return;
    inFlight.current=true;setBusy(true);
    setError(null);
    try {
      const session = await firebaseLogin(email.trim(), password, captcha.current, accepted,verifyDiscordOtp);
      router.replace(session.redirect);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
      inFlight.current=false;setBusy(false); setAttempt(n => n + 1);
    }
  };

  return (
    <main className="nimbus-auth-layout relative grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      <AuthArtwork content={content}/>{discordOtpDialog}
      <div className="relative z-10 flex min-w-0 min-h-dvh items-center justify-center px-5 py-10">
      <div className="glass-raised animate-rise w-full max-w-sm p-8">
        <h1 className="text-center text-xl font-semibold tracking-[0.35em]"><BrandName /></h1>
        <p className="mt-1 text-center text-xs text-muted">One platform. Every service.</p>

        {maintenance&&<p role="status" className="mt-4 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-sm text-amber-200">NIMBUS is under maintenance. Customer sign-in is temporarily unavailable. Administrators may still sign in.</p>}
        <form onSubmit={onSubmit} className="mt-8 space-y-4" aria-describedby={error ? "login-error" : undefined}>
          <div>
            <label className="label" htmlFor="email">Email address</label>
            <input id="email" className="input" type="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
          </div>
          <div>
            <label className="label" htmlFor="password">Password</label>
            <input id="password" type="password" className="input" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} />
          </div>
          {error ? <p id="login-error" role="alert" className="rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</p> : null}
          <TermsConsent content={content} error={termsError} accepted={accepted} onChange={setAccepted}/>
          <Captcha action="login" attempt={attempt} onToken={onCaptcha} />
          <button type="submit" className="btn-primary w-full" disabled={busy || !ready || !termsReady(content,accepted)}>{busy ? "Signing in…" : "Sign in"}</button>
        </form>

        {googleClientId ? (
          <>
            <div className="my-5 flex items-center gap-3 text-xs text-muted"><span className="h-px flex-1 bg-white/10" />or<span className="h-px flex-1 bg-white/10" /></div>
            <div id="google-signin" className={`flex justify-center ${!ready || busy || !termsReady(content,accepted) ? "pointer-events-none opacity-50" : ""}`} />
          </>
        ) : null}

        <p className="mt-5 text-center text-sm text-muted">New here? <Link className="text-white underline underline-offset-4" href="/register">Create an account</Link></p>
        <p className="mt-6 text-center text-[11px] leading-relaxed text-muted">
          Protected by rate limiting and audit logging.<br />
          New customers start with no service access. The owner assigns services after registration.
        </p>
      </div>
      </div>
    </main>
  );
}


