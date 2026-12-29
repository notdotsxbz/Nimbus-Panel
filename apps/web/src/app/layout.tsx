import { DestructiveConfirmationHost } from "@/components/action-confirmation";
import type { Metadata, Viewport } from "next";
import { ProtectionMonitor } from "@/components/protection-monitor";
import { BrandingSync } from "@/components/branding";
import { AppearanceSync } from "@/components/appearance-sync";
import { BackgroundImage } from "@/components/background-image";
import { BrandedLoadingScreen } from "@/components/branded-loading-screen";
import { NO_FLASH_SCRIPT } from "@/lib/theme";
import { INTRO_CONFIG_SCRIPT } from "@/lib/intro-config";
import { INTRO_SESSION_SCRIPT } from "@/lib/intro-session";
import { LOGIN_ARTWORK_PRELOAD_SCRIPT } from "@/lib/login-artwork";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "NIMBUS — Hosting Panel", template: "%s · NIMBUS" },
  description: "One Platform. Every Service. Every Device. Total Control.",
  manifest: "/manifest.webmanifest",
  icons: { icon: [{ url: "/icon.svg", type: "image/svg+xml", sizes: "any" }] },
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "NIMBUS" },
};

export const viewport: Viewport = {
  themeColor: "#000000",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning data-animations="on">
      <head>
        {/* Applies the cached theme before first paint — no flash, no layout shift */}
        <script id="nimbus-theme-noflash" dangerouslySetInnerHTML={{ __html: NO_FLASH_SCRIPT }} />
        <script id="nimbus-intro-session" dangerouslySetInnerHTML={{ __html: INTRO_SESSION_SCRIPT }} />
        <script id="nimbus-intro-config" dangerouslySetInnerHTML={{ __html: INTRO_CONFIG_SCRIPT }} />
        <script id="nimbus-artwork-preload" dangerouslySetInnerHTML={{ __html: LOGIN_ARTWORK_PRELOAD_SCRIPT }} />
      </head>
      <body className="font-sans">
        <ProtectionMonitor />
        <BackgroundImage />
        <AppearanceSync />
        <BrandingSync />
        <BrandedLoadingScreen />
        <DestructiveConfirmationHost />
        <div className="relative z-10 min-h-dvh">{children}</div>
      </body>
    </html>
  );
}

