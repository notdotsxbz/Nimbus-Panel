"use client";


import { useEffect, useState } from "react";

/** Short branded transition on initial document load only; never blocks indefinitely. */
export function RocketLoadingScreen() {
  const [phase, setPhase] = useState<"loading" | "launching" | "fading" | "hidden">("loading");

  useEffect(() => {
    if (phase === "hidden") return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      document.documentElement.dataset.animations === "off";
    const duration = reducedMotion ? 0 : phase === "loading" ? 250 : phase === "launching" ? 320 : 180;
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
      <div className="nimbus-rocket-brand"><span className="inline-flex items-center gap-2"><img src="data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20512%20512%22%3E%0A%20%20%3Crect%20width%3D%22512%22%20height%3D%22512%22%20rx%3D%22112%22%20fill%3D%22%23000000%22%2F%3E%0A%20%20%3Crect%20x%3D%2256%22%20y%3D%2256%22%20width%3D%22400%22%20height%3D%22400%22%20rx%3D%2288%22%20fill%3D%22rgba%28255%2C255%2C255%2C0.06%29%22%20stroke%3D%22rgba%28255%2C255%2C255%2C0.18%29%22%20stroke-width%3D%224%22%2F%3E%0A%20%20%3Cpath%20d%3D%22M150%20340%20L150%20172%20L200%20172%20L312%20282%20L312%20172%20L362%20172%20L362%20340%20L312%20340%20L200%20230%20L200%20340%20Z%22%20fill%3D%22%23FFFFFF%22%2F%3E%0A%20%20%3Ccircle%20cx%3D%22352%22%20cy%3D%22180%22%20r%3D%2214%22%20fill%3D%22rgba%28255%2C255%2C255%2C0.5%29%22%2F%3E%0A%3C%2Fsvg%3E%0A%0A" alt="" width={32} height={32} className="h-8 w-8 shrink-0"/>NIMBUS</span></div>
      <div className="nimbus-rocket-powered">Powered by <strong>ASTREVONE</strong></div>
      <span className="sr-only">Loading</span>
    </div>
  );
}

