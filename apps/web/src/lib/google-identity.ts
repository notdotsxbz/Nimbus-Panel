export type GoogleIdentity = {
  accounts: {
    id: {
      initialize: (options: { client_id: string; callback: (response: { credential: string }) => void }) => void;
      renderButton: (element: HTMLElement, options: Record<string, unknown>) => void;
    };
  };
};

const SDK_URL = "https://accounts.google.com/gsi/client";
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** One in-flight SDK load per document, shared by login and registration.
 * Reuse a loaded SDK or an existing script, and recover from failed scripts. */
export function createGoogleIdentityLoader(
  getIdentity: () => GoogleIdentity | undefined,
  doc: Pick<Document, "querySelector" | "createElement" | "head">,
  timeoutMs = 8000,
) {
  let pending: Promise<GoogleIdentity> | undefined;
  return function load(): Promise<GoogleIdentity> {
    const ready = getIdentity();
    if (ready) return Promise.resolve(ready);
    if (pending) return pending;

    const attempt = new Promise<GoogleIdentity>((resolve, reject) => {
      const existing = doc.querySelector<HTMLScriptElement>(`script[src="${SDK_URL}"]`);
      const script = existing ?? doc.createElement("script");
      let settled = false;
      let timer: ReturnType<typeof setTimeout>;
      let poll: ReturnType<typeof setInterval>;
      const cleanup = () => {
        clearTimeout(timer); clearInterval(poll);
        script.removeEventListener("load", check);
        script.removeEventListener("error", fail);
      };
      function check() {
        const identity = getIdentity();
        if (!settled && identity) {
          settled = true; cleanup(); resolve(identity);
        }
      }
      function fail() {
        if (settled) return;
        // A load event can have occurred before this caller mounted, or the
        // script can have failed earlier. Remove it so the next try is fresh.
        settled = true; cleanup(); script.remove();
        reject(new Error("Google sign-in could not load."));
      }
      script.addEventListener("load", check);
      script.addEventListener("error", fail);
      poll = setInterval(check, 100);
      timer = setTimeout(() => { check(); if (!settled) fail(); }, timeoutMs);
      if (!existing) {
        script.src = SDK_URL; script.async = true; script.defer = true;
        try { doc.head.appendChild(script); } catch { fail(); }
      }
      check();
    });
    pending = attempt.then(
      identity => { pending = undefined; return identity; },
      error => { pending = undefined; throw error; },
    );
    return pending;
  };
}

let loadInBrowser: ReturnType<typeof createGoogleIdentityLoader> | undefined;
export function loadGoogleIdentity() {
  loadInBrowser ??= createGoogleIdentityLoader(() => {
    const identity = (window as Window & { google?: GoogleIdentity }).google;
    return typeof identity?.accounts?.id?.initialize === "function" &&
      typeof identity.accounts.id.renderButton === "function" ? identity : undefined;
  }, document);
  return loadInBrowser();
}

/** Retry only transient public configuration/load failures, never sign-in POSTs.
 * The active guard prevents a retry after navigation or unmount. */
export async function retryGoogleLoad<T>(
  load: () => Promise<T>,
  retryable: (error: unknown) => boolean,
  active: () => boolean,
  delays: readonly number[] = [400, 1200],
  wait: (ms: number) => Promise<void> = pause,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    if (!active()) throw new Error("Google sign-in cancelled");
    try { return await load(); }
    catch (error) {
      if (!active() || !retryable(error) || attempt >= delays.length) throw error;
      await wait(delays[attempt]!);
    }
  }
}
