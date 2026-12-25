"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { api, currentUser, DISCORD_SETUP_OFFER_KEY, type SessionUser } from "@/lib/api";
import { shouldOfferDiscordSetup, type DiscordSetupStatus } from "@/lib/discord-setup-offer";

export function DiscordSetupPrompt({ user }: { user: SessionUser }) {
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const [offer, setOffer] = useState<DiscordSetupStatus | null>(null);

  useEffect(() => {
    let active = true;
    const id = user.id;
    try {
      if (sessionStorage.getItem(DISCORD_SETUP_OFFER_KEY) !== id) return;
      if (user.mustChangePassword) {
        sessionStorage.removeItem(DISCORD_SETUP_OFFER_KEY);
        return;
      }
    } catch { return; }
    const check = async () => {
      let status: DiscordSetupStatus | null = null;
      try { status = await api.get<DiscordSetupStatus>("/auth/discord-mfa"); }
      catch { /* Optional setup must never block dashboard access. */ }
      if (!active || currentUser()?.id !== id) return;
      try {
        if (sessionStorage.getItem(DISCORD_SETUP_OFFER_KEY) !== id) return;
        sessionStorage.removeItem(DISCORD_SETUP_OFFER_KEY);
      } catch { return; }
      if (status && shouldOfferDiscordSetup(status, user.mustChangePassword)) setOffer(status);
    };
    void check();
    return () => { active = false; };
  }, [user.id, user.mustChangePassword]);

  useEffect(() => {
    if (offer && dialog.current && !dialog.current.open) dialog.current.showModal();
    else if (!offer && dialog.current?.open) dialog.current.close();
  }, [offer]);

  function dismiss() { setOffer(null); }
  function interested() {
    dismiss();
    router.push("/account#discord-2fa");
  }

  return (
    <dialog ref={dialog} aria-labelledby="discord-setup-title" aria-describedby="discord-setup-description"
      onCancel={event => { event.preventDefault(); dismiss(); }}
      className="nimbus-email-otp m-auto w-[min(440px,calc(100vw-32px))] rounded-3xl border border-[var(--nb-border)] bg-[var(--nb-surface-raised)] p-6 text-[var(--nb-text)] shadow-2xl">
      <div className="space-y-5">
        <div className="mx-auto grid size-14 place-items-center rounded-2xl border border-indigo-400/25 bg-indigo-500/10 text-indigo-300" aria-hidden="true">
          <svg viewBox="0 0 24 24" className="size-7" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>
        </div>
        <div className="space-y-2 text-center">
          <h2 id="discord-setup-title" className="text-xl font-semibold">Connect Discord for two-factor authentication</h2>
          <p id="discord-setup-description" className="text-sm leading-relaxed text-muted">Protect your Nimbus account with an extra verification step. Once enabled, your sign-in codes will arrive in a direct message from the Nimbus Discord bot.</p>
        </div>
        <p className="rounded-xl border border-white/10 bg-white/5 p-3 text-xs leading-relaxed text-muted">Setup is optional. {offer?.oauthConfigured ? "You can authorize your Discord account and confirm a code in your DMs." : "You can enroll your Discord account in Account Settings."} You can also set it up later.</p>
        <div className="grid gap-2 sm:grid-cols-2">
          <button className="btn-primary" onClick={interested}>I&apos;m interested</button>
          <button className="btn-ghost" onClick={dismiss}>Not interested</button>
        </div>
      </div>
    </dialog>
  );
}
