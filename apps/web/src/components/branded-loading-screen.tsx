"use client";

import { useCallback, useEffect, useState } from "react";

/** Initial document intro only. Autoplay is muted and never blocks indefinitely. */
export function BrandedLoadingScreen() {
  const [phase, setPhase] = useState<"initial" | "playing" | "fading" | "hidden">("initial");
  const finish = useCallback(() => {
    setPhase(previous => previous === "hidden" || previous === "fading" ? previous : "fading");
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (motion.matches || root.dataset.animations === "off" || root.classList.contains("low-bandwidth")) {
      setPhase("hidden");
      return;
    }
    setPhase("playing");
    const timer = window.setTimeout(finish, 7200);
    const reduce = (event: MediaQueryListEvent) => { if (event.matches) setPhase("hidden"); };
    motion.addEventListener("change", reduce);
    return () => {
      window.clearTimeout(timer);
      motion.removeEventListener("change", reduce);
    };
  }, [finish]);

  useEffect(() => {
    if (phase !== "fading") return;
    const timer = window.setTimeout(() => setPhase("hidden"), 180);
    return () => window.clearTimeout(timer);
  }, [phase]);

  if (phase === "hidden") return null;
  return (
    <div className="nimbus-video-loader" data-phase={phase}>
      <div className="nimbus-video-lockup" role="status" aria-live="polite">
        <span className="sr-only">Loading Nimbus</span>
        <div className="nimbus-video-stage" aria-hidden="true">
          {phase !== "initial" && (
            <video
              src="/media/logo_sliding_name.mp4"
              width={1286}
              height={724}
              autoPlay
              muted
              playsInline
              preload="auto"
              disablePictureInPicture
              onCanPlay={event => {
                const video = event.currentTarget;
                // Set the actual DOM property before explicitly requesting playback.
                // Native autoplay remains as a fallback; the bounded timeout releases the overlay.
                video.muted = true;
                if (video.paused && !video.ended) void video.play().catch(() => {});
              }}
              onEnded={finish}
              onError={finish}
            />
          )}
        </div>
        <div className="nimbus-video-powered">Powered by <strong>ASTREVONE</strong></div>
      </div>
      <button type="button" className="nimbus-video-skip" onClick={finish}>Skip intro</button>
    </div>
  );
}
