import { BadRequestException, ServiceUnavailableException } from "@nestjs/common";
import { env } from "../../config/env";

export type CaptchaCredentials = { enabled: boolean; siteKey: string; secret: string };

// Environment configuration remains a backwards-compatible fallback.
export function environmentCaptcha(): CaptchaCredentials {
  const siteKey = process.env.TURNSTILE_SITE_KEY?.trim() ?? "";
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim() ?? "";
  return { enabled: !!(siteKey || secret), siteKey, secret };
}

export function captchaConfig(credentials = environmentCaptcha()) {
  if (credentials.enabled && (!credentials.siteKey || !credentials.secret)) throw new ServiceUnavailableException("CAPTCHA configuration incomplete; contact the administrator.");
  return { enabled: credentials.enabled, siteKey: credentials.enabled ? credentials.siteKey : "" };
}

export async function verifyCaptcha(token: unknown, action: "login" | "register" | "captcha-settings" | "under-attack", request = fetch, credentials = environmentCaptcha()) {
  if (!captchaConfig(credentials).enabled) return;
  if (typeof token !== "string" || !token || token.length > 2048) throw new BadRequestException("Complete the security verification.");
  let result: { success?: boolean; action?: string; hostname?: string };
  try {
    const response = await request("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: credentials.secret, response: token }),
      signal: AbortSignal.timeout(8000), redirect: "error",
    });
    if (!response.ok) throw Error("Verification unavailable");
    result = await response.json();
  } catch { throw new ServiceUnavailableException("Security verification is temporarily unavailable. Try again."); }
  if (!result.success || result.action !== action || result.hostname !== new URL(env.webUrl).hostname) {
    throw new BadRequestException("Security verification failed or expired. Complete a fresh challenge.");
  }
}

