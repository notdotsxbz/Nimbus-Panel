"use client";
import { BrandName } from "@/components/branding";

import { useEffect, useState } from "react";

/** Short branded transition on initial document load only; never blocks indefinitely. */
export function RocketLoadingScreen() {
  const [phase, setPhase] = useState<"loading" | "launching" | "fading" | "hidden">("loading");

  useEffect(() => {
    if (phase === "hidden") return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      document.documentElement.dataset.animations === "off";
    const duration = phase === "loading" ? 850 : reducedMotion ? 0 : phase === "launching" ? 650 : 350;
    const next = phase === "loading" ? (reducedMotion ? "hidden" : "launching") :
      phase === "launching" ? "fading" : "hidden";
    const timer = window.setTimeout(() => setPhase(next), duration);
    return () => window.clearTimeout(timer);
  }, [phase]);

  if (phase === "hidden") return null;
  return (
    <div className="nimbus-rocket-loader" data-phase={phase} role="status" aria-live="polite" aria-label="Loading NIMBUS">
      <div className="nimbus-rocket-stage" aria-hidden="true">
        <svg className="nimbus-rocket" viewBox="0 0 100 140" width="110" height="154" fill="none">
          <defs>
            <linearGradient id="rocket-metal" x1="0" y1="0" x2="1" y2="1"><stop stopColor="#f8fafc"/><stop offset=".52" stopColor="#a5c6e8"/><stop offset="1" stopColor="#354968"/></linearGradient>
            <linearGradient id="rocket-fin" x2=".8" y2="1"><stop stopColor="#93c5fd"/><stop offset="1" stopColor="#4f46e5"/></linearGradient>
            <radialGradient id="rocket-glass"><stop stopColor="#67e8f9"/><stop offset=".75" stopColor="#1e3a8a"/><stop offset="1" stopColor="#0f172a"/></radialGradient>
            <linearGradient id="rocket-exhaust" x2="0" y2="1"><stop stopColor="#f8fafc"/><stop offset=".4" stopColor="#67e8f9"/><stop offset="1" stopColor="#6366f1" stopOpacity="0"/></linearGradient>
          </defs>
          <path d="M30 62 14 84v20l20-13M70 62l16 22v20L66 91" fill="url(#rocket-fin)" stroke="#a5b4fc" strokeWidth="1.5"/>
          <path d="M50 6C23 29 25 61 32 88h36C75 61 77 29 50 6Z" fill="url(#rocket-metal)" stroke="#e2e8f0" strokeWidth="1.4"/>
          <path d="M50 7 38 22h24Z" fill="#dbeafe"/>
          <path d="M33 77h34M47 15C35 32 32 50 36 65" stroke="#f8fafc" strokeOpacity=".55" strokeWidth="2" strokeLinecap="round"/>
          <circle cx="50" cy="43" r="15" fill="#172e50" stroke="#dbeafe" strokeWidth="2"/>
          <circle cx="50" cy="43" r="11" fill="url(#rocket-glass)"/>
          <path d="M43 40q2-5 7-6" stroke="#fff" strokeOpacity=".75" strokeWidth="2" strokeLinecap="round"/>
          <path d="M39 88h22l-3 9H42Z" fill="#64748b" stroke="#cbd5e1"/>
          <path className="nimbus-rocket-flame" d="M40 98Q50 140 60 98Z" fill="url(#rocket-exhaust)"/>
          <path className="nimbus-rocket-flame-inner" d="M46 98Q50 124 54 98Z" fill="#f0fdff"/>
        </svg>
        <div className="nimbus-rocket-smoke" />
      </div>
      <div className="nimbus-rocket-brand"><BrandName /></div>
      <div className="nimbus-rocket-powered">Powered by <strong>ASTREVONE</strong></div>
      <span className="sr-only">Loading</span>
    </div>
  );
}

