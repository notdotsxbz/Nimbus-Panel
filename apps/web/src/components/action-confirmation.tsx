"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type PointerEvent } from "react";
import { usePathname } from "next/navigation";

import { HOLD_MS, holdProgress, slideProgress, slideComplete, holdBorderPath } from "@/lib/action-gestures";
const CONFIRM_EVENT = "nimbus-destructive-confirmation";
type Request = { message: string; resolve: (approved: boolean) => void };

/** Fail closed if the confirmation host is unavailable or another prompt is open. */
export function confirmDeletion(message: string): Promise<boolean> {
  return new Promise(resolve => {
    const event = new CustomEvent<Request>(CONFIRM_EVENT, { cancelable: true, detail: { message, resolve } });
    if (window.dispatchEvent(event)) resolve(false);
  });
}

export function HoldToConfirm({ children, onConfirm, disabled = false, className = "" }: {
  children: ReactNode; onConfirm: () => void | Promise<void>; disabled?: boolean; className?: string;
}) {
  const [progress, setProgress] = useState(0);
  const [running, setRunning] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const [border, setBorder] = useState({ width: 0, height: 0, path: "" });
  useEffect(() => {
    const element = button.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      const radius = parseFloat(getComputedStyle(element).borderTopLeftRadius);
      const path = holdBorderPath(width, height, radius);
      setBorder(previous => previous.width === width && previous.height === height && previous.path === path ? previous : { width, height, path });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const start = useRef<number | null>(null);
  const frame = useRef(0);
  const pointer = useRef<number | null>(null);
  const latest = useRef(onConfirm);
  latest.current = onConfirm;
  const stop = () => {
    start.current = null;
    pointer.current = null;
    cancelAnimationFrame(frame.current);
    setProgress(0);
  };
  useEffect(() => {
    const abort = () => { start.current = null; pointer.current = null; cancelAnimationFrame(frame.current); setProgress(0); };
    window.addEventListener("blur", abort);
    document.addEventListener("visibilitychange", abort);
    return () => {
      window.removeEventListener("blur", abort);
      document.removeEventListener("visibilitychange", abort);
      start.current = null;
      cancelAnimationFrame(frame.current);
    };
  }, []);
  useEffect(() => { if (disabled) stop(); }, [disabled]);
  const begin = () => {
    if (disabled || running || start.current !== null) return;
    start.current = performance.now();
    const tick = (now: number) => {
      if (start.current === null) return;
      const fraction = holdProgress(start.current, now);
      if (fraction >= 1) {
        start.current = null;
        pointer.current = null;
        setProgress(1);
        setRunning(true);
        Promise.resolve().then(() => latest.current()).finally(() => { setRunning(false); setProgress(0); }).catch(() => {});
      } else {
        setProgress(fraction);
        frame.current = requestAnimationFrame(tick);
      }
    };
    frame.current = requestAnimationFrame(tick);
  };
  const remaining = Math.max(0, HOLD_MS * (1 - progress) / 1000);
  const trace = (running ? 1 : progress) * 100;
  return <button ref={button} type="button" className={`btn-danger nimbus-hold-action ${className}`} data-holding={trace > 0 ? "true" : undefined} disabled={disabled || running}
    aria-label={typeof children === "string" ? children + " — hold for 3 seconds" : "Hold for 3 seconds to confirm"}
    onPointerDown={e => { if (!e.isPrimary || e.button !== 0 || disabled || running) return; pointer.current = e.pointerId; e.currentTarget.setPointerCapture(e.pointerId); begin(); }}
    onPointerMove={e => { if (pointer.current !== e.pointerId) return; const r = e.currentTarget.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) stop(); }}
    onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}
    onBlur={stop}
    onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); if (!e.repeat) begin(); } }}
    onKeyUp={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); stop(); } }}
    onClick={e => e.preventDefault()} onContextMenu={e => e.preventDefault()}>
    {border.path && trace > 0 && <svg aria-hidden="true" focusable="false" className="nimbus-hold-perimeter" viewBox={`0 0 ${border.width} ${border.height}`} preserveAspectRatio="none">
      <path className="nimbus-hold-track" d={border.path}/>
      <path className="nimbus-hold-trail" d={border.path} pathLength={100} strokeDasharray={`${trace} 100`}/>
      <path className="nimbus-hold-dot" d={border.path} pathLength={100} strokeDasharray="0.01 99.99" strokeDashoffset={-trace}/>
    </svg>}
    <span className="nimbus-hold-label">
      <span className="nimbus-hold-caption" data-visible={!running && progress === 0}>{children}<small>Hold 3s</small></span>
      <span className="nimbus-hold-caption" data-visible={!running && progress > 0}>Keep holding<small>{remaining.toFixed(1)}s remaining</small></span>
      <span className="nimbus-hold-caption" data-visible={running}>Confirming…</span>
    </span>
  </button>;
}

export function DestructiveConfirmationHost() {
  const [request, setRequest] = useState<Request | null>(null);
  const pending = useRef<Request | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const label = useId();
  const description = useId();
  const pathname = usePathname();
  const settle = (approved: boolean) => {
    const current = pending.current;
    if (!current) return;
    pending.current = null;
    dialog.current?.close();
    setRequest(null);
    current.resolve(approved);
  };
  useEffect(() => {
    const listen = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const next = event.detail as Request;
      event.preventDefault();
      if (pending.current) { next.resolve(false); return; }
      pending.current = next;
      setRequest(next);
    };
    window.addEventListener(CONFIRM_EVENT, listen);
    return () => {
      window.removeEventListener(CONFIRM_EVENT, listen);
      pending.current?.resolve(false);
      pending.current = null;
    };
  }, []);
  useEffect(() => { settle(false); }, [pathname]);
  useEffect(() => {
    if (request && dialog.current && !dialog.current.open) {
      try { dialog.current.showModal(); } catch { settle(false); }
    }
  }, [request]);
  return <dialog ref={dialog} className="nimbus-confirm-dialog glass-raised" aria-labelledby={label} aria-describedby={description}
    onCancel={e => { e.preventDefault(); settle(false); }}
    onClick={e => { if (e.target === e.currentTarget) { const r = e.currentTarget.getBoundingClientRect(); if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) settle(false); } }}>
    {request && <div className="space-y-5">
      <div><h2 id={label} className="text-xl font-semibold">Confirm deletion</h2><p id={description} className="mt-2 break-words text-sm text-muted">{request.message}</p></div>
      <p className="text-xs text-muted">Press and hold for 3 seconds to confirm. Release early to cancel the hold.</p>
      <div className="flex flex-wrap gap-2"><button autoFocus type="button" className="btn-ghost flex-1" onClick={() => settle(false)}>Cancel</button><HoldToConfirm className="flex-1" onConfirm={() => settle(true)}>Confirm</HoldToConfirm></div>
    </div>}
  </dialog>;
}

/** Drag to the end and release. Keyboard/assistive-tech activation is equivalent. */
export function SlideAction({ label, busyLabel, disabled = false, busy = false, submit = false, onConfirm, className = "" }: {
  label: string; busyLabel?: string; disabled?: boolean; busy?: boolean; submit?: boolean; onConfirm?: () => void | Promise<void>; className?: string;
}) {
  const [progress, setProgress] = useState(0);
  const [pending, setPending] = useState(false);
  const track = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ id: number; x: number; distance: number } | null>(null);
  const reset = () => { drag.current = null; setProgress(0); };
  const blocked = disabled || busy || pending;
  useEffect(() => { if (blocked) reset(); }, [blocked]);
  useEffect(() => {
    const cancel = () => { drag.current = null; setProgress(0); };
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", cancel);
    return () => { window.removeEventListener("blur", cancel); document.removeEventListener("visibilitychange", cancel); };
  }, []);
  const activate = () => {
    if (blocked) return;
    if (submit) { track.current?.form?.requestSubmit(); return; }
    setPending(true);
    Promise.resolve().then(() => onConfirm?.()).finally(() => setPending(false)).catch(() => {});
  };
  const amount = (e: PointerEvent<HTMLButtonElement>) => {
    const active = drag.current;
    return active && active.id === e.pointerId ? slideProgress(active.x, e.clientX, active.distance) : 0;
  };
  return <button ref={track} type="button" className={`nimbus-slide-action ${className}`} disabled={blocked}
    aria-label={`${label}. Slide right, or activate with keyboard.`}
    onPointerDown={e => {
      if (!e.isPrimary || e.button !== 0 || blocked) return;
      const thumb = e.currentTarget.querySelector(".nimbus-slide-thumb")?.getBoundingClientRect();
      if (!thumb || e.clientX < thumb.left || e.clientX > thumb.right) return;
      drag.current = { id: e.pointerId, x: e.clientX, distance: Math.max(1, e.currentTarget.clientWidth - 48) };
      e.currentTarget.setPointerCapture(e.pointerId);
    }}
    onPointerMove={e => { if (drag.current?.id === e.pointerId) setProgress(amount(e)); }}
    onPointerUp={e => { if (drag.current?.id === e.pointerId) { const active = drag.current; const r = e.currentTarget.getBoundingClientRect(); const complete = slideComplete(active.x, e.clientX, active.distance) && e.clientY >= r.top - 12 && e.clientY <= r.bottom + 12; reset(); if (complete) activate(); } }}
    onPointerCancel={reset} onLostPointerCapture={reset} onBlur={reset}
    onClick={e => { e.preventDefault(); if (e.detail === 0) activate(); }}>
    <span aria-hidden="true" className="nimbus-slide-fill" style={{ width: `${progress * 100}%` }}/>
    <span className="nimbus-slide-label">{busy || pending ? (busyLabel || "Please wait…") : `Slide to ${label.toLowerCase()}`}</span>
    <span aria-hidden="true" className="nimbus-slide-thumb" style={{ left: `calc(${progress * 100}% + ${4 - progress * 48}px)` }}><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6"/></svg></span>
  </button>;
}
