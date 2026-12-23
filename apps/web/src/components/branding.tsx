"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

type Branding = { panelName: string; logoUrl: string; fontFamily: string };
const defaults: Branding = { panelName: "NIMBUS", logoUrl: "", fontFamily: "system" };
const fonts: Record<string,string> = { system: "system-ui, sans-serif", arial: "Arial, sans-serif", verdana: "Verdana, sans-serif", georgia: "Georgia, serif", trebuchet: "'Trebuchet MS', sans-serif", mono: "ui-monospace, monospace" };
let current = defaults;
const defaultFavicon = "/icon.svg";
let requestedFavicon: string | undefined;
function syncFavicon(logoUrl: string) {
  if (requestedFavicon === logoUrl) return;
  requestedFavicon = logoUrl;
  const setIcon = (href: string) => {
    let link = document.head.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    if (href === defaultFavicon) {
      link.type = "image/svg+xml";
      link.sizes.value = "any";
    } else {
      link.removeAttribute("type");
      link.removeAttribute("sizes");
    }
    link.href = href;
    link.referrerPolicy = "no-referrer";
  };
  setIcon(defaultFavicon);
  if (!logoUrl) return;
  try {
    const url = new URL(logoUrl);
    if (url.protocol !== "https:" || url.username || url.password) return;
    const image = new Image();
    image.referrerPolicy = "no-referrer";
    image.onload = () => {
      if (requestedFavicon === logoUrl) setIcon(url.href);
    };
    image.src = url.href;
  } catch { /* Keep the bundled icon if the configured logo is invalid. */ }
}
export function applyBranding(value: Partial<Branding>) {
  current = { ...defaults, ...value };
  document.documentElement.style.setProperty("--nb-brand-font", fonts[current.fontFamily] ?? fonts.system);
  document.title = current.panelName + " — Hosting Panel";
  syncFavicon(current.logoUrl);
  window.dispatchEvent(new Event("nimbus-branding"));
}
export function BrandingSync() {
  useEffect(() => {
    let active = true;
    const refresh = () => { void api.get<Branding>("/appearance/public-settings").then(value => { if (active) applyBranding(value); }).catch(() => {}); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { active = false; window.removeEventListener("focus", refresh); };
  }, []);
  return null;
}
export function useBranding() {
  const [value, setValue] = useState(defaults);
  useEffect(() => {
    const update = () => setValue(current);
    update();
    window.addEventListener("nimbus-branding", update);
    return () => window.removeEventListener("nimbus-branding", update);
  }, []);
  return value;
}
export function BrandName() {
  const brand = useBranding();
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [brand.logoUrl]);
  return <span className="inline-flex items-center gap-2">{brand.logoUrl && !failed && <img src={brand.logoUrl} alt="" className="h-8 w-8 shrink-0 object-contain" onError={() => setFailed(true)} referrerPolicy="no-referrer" />}<span>{brand.panelName}</span></span>;
}

