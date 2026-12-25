/**
 * Mock verification service: swap verifyCode / resendCode for calls to your own API.
 * The right code is 482916. The answer takes a fixed 1 s, so the waiting beat always lasts the same time.
 * The row never learns the code: it only reacts to the answer.
 */
export const VALID_CODE = '482916'
export const VERIFY_LATENCY_MS = 1000
export const RESEND_LATENCY_MS = 700
export const MAX_ATTEMPTS = 5

export interface VerifyResult {
  ok: boolean
  /** Attempts left after this one (0 = locked until a new code is sent). */
  attemptsLeft: number
}

let attempts = MAX_ATTEMPTS

export function verifyCode(code: string): Promise<VerifyResult> {
  return new Promise((resolve) => {
    window.setTimeout(() => {
      const ok = code === VALID_CODE
      attempts = ok ? MAX_ATTEMPTS : Math.max(0, attempts - 1)
      resolve({ ok, attemptsLeft: attempts })
    }, VERIFY_LATENCY_MS)
  })
}

/** Sends a new code; a new code also gives the attempts back. */
export function resendCode(): Promise<void> {
  return new Promise((resolve) => {
    window.setTimeout(() => {
      attempts = MAX_ATTEMPTS
      resolve()
    }, RESEND_LATENCY_MS)
  })
}

export function resetCodeService() {
  attempts = MAX_ATTEMPTS
}
