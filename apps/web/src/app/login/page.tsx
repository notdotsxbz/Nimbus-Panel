"use client";
import { SlideAction } from "@/components/action-confirmation";
import { useDiscordOtpVerification } from "@/components/email-otp-verification";
import { AuthArtwork, TermsConsent, usePortalContent, termsReady } from "@/components/portal-content";
import { Captcha } from "@/components/captcha";
import { BrandName } from "@/components/branding";
import { GoogleAuthButton } from "@/components/google-auth-button";

import { FormEvent, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, firebaseGoogleRegister, firebaseLogin } from "@/lib/api";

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
  const onGoogleCredential = async (credential: string) => {
    if (!credential || inFlight.current) return;
    if (!allowed.current) { setError("Please accept the terms first."); return; }
    if (captcha.current === undefined) { setError("Complete security verification first."); return; }
    inFlight.current=true;setBusy(true);
    setError(null);
    try {
      const session = await firebaseGoogleRegister(credential, undefined, undefined, captcha.current, consent.current,verifyDiscordOtp);
      router.replace(session.redirect);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Google sign-in failed");
      inFlight.current=false;setBusy(false);setAttempt(n => n + 1);
    }
  };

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
          <SlideAction submit label="Sign in" busy={busy} busyLabel="Signing in…" disabled={!ready || !termsReady(content,accepted)} className="w-full" />
        </form>

        <div className="mt-5"><GoogleAuthButton onCredential={onGoogleCredential} disabled={!ready || busy || !termsReady(content,accepted)} disabledReason={busy?"Signing in…":!ready?"Complete security verification first.":"Accept the terms and conditions to continue."}/></div>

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


