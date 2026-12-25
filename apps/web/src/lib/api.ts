/** Minimal typed API client. Session token lives in localStorage and is sent
 *  as a Bearer header; the API also sets an httpOnly cookie for same-site use.
 *
 *  Base URL resolution — the fix for production "Failed to fetch":
 *   1. NEXT_PUBLIC_API_URL when provided (baked in at build time by the installer)
 *   2. Same-origin ("/api/v1") otherwise — nginx proxies /api/ to the backend,
 *      so the panel works on any domain without a rebuild. Never localhost. */

const API = (process.env.NEXT_PUBLIC_API_URL ?? "").replace(/\/$/, "") + "/api/v1";
const REQUEST_TIMEOUT_MS = 30_000;
export const DISCORD_SETUP_OFFER_KEY = "nimbus.discord-setup-offer";

export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

function normalizeNetworkError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof Error && err.name === "AbortError") return new ApiError(0, "Request timed out. The server may still be processing it; check the current status before retrying.");
  // fetch() rejects with TypeError "Failed to fetch" on DNS/TLS/mixed-content
  // failures — surface a readable, actionable message instead.
  return new ApiError(0, "Cannot reach the NIMBUS API server. Check your connection or try again shortly.");
}

export function redirectForProtection() {
  if(typeof window!=="undefined" && window.location.pathname!=="/security-check") window.location.replace("/security-check?next="+encodeURIComponent(window.location.pathname+window.location.search));
}

export type AuthSession = {token:string;user:SessionUser;redirect:string};
export type EmailOtpHandler = (challengeId:string,method?:"email"|"discord")=>Promise<AuthSession>;

async function request<T>(path: string, init: RequestInit = {}, onEmailOtp?:EmailOtpHandler): Promise<T> {
  const token = typeof window !== "undefined" ? localStorage.getItem("nimbus.token") : null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${API}${path}`, {
      ...init,
      cache: "no-store",
      signal: controller.signal,
      headers: {
        "content-type": "application/json",
        "x-request-id": crypto.randomUUID(),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (body?.code==="UNDER_ATTACK") redirectForProtection();
      throw new ApiError(res.status, (body as { message?: string }).message ?? res.statusText, (body as { code?: string }).code);
    }
    if (typeof window !== "undefined" && ["/auth/firebase", "/auth/register", "/auth/owner-local-bootstrap-login", "/auth/login"].includes(path) && body?.mfaRequired === true && typeof body.challengeId === "string") {
      if(body.mfaMethod==="email"){
        clearTimeout(timer);
        if(path!=="/auth/register"||!onEmailOtp)throw new ApiError(401,"Please complete email verification on the registration page.");
        return await onEmailOtp(body.challengeId,"email") as T;
      }
      clearTimeout(timer);
      if(!onEmailOtp)throw new ApiError(401,"Complete Discord verification on the sign-in page.");
      return await onEmailOtp(body.challengeId,"discord") as T;
    }
    return body as T;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw normalizeNetworkError(err);
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  get: <T,>(path: string) => request<T>(path),
  post: <T,>(path: string, data?: unknown, onEmailOtp?:EmailOtpHandler) =>
    request<T>(path, { method: "POST", body: data ? JSON.stringify(data) : undefined },onEmailOtp),
  put: <T,>(path: string, data?: unknown) =>
    request<T>(path, { method: "PUT", body: data ? JSON.stringify(data) : undefined }),
  patch: <T,>(path: string, data?: unknown) =>
    request<T>(path, { method: "PATCH", body: data ? JSON.stringify(data) : undefined }),
  del: <T,>(path: string, data?: unknown) =>
    request<T>(path, { method: "DELETE", body: data === undefined ? undefined : JSON.stringify(data) }),
  /** Raw fetch for non-JSON operations (file upload/download) with auth. */
  raw: (path: string, init: RequestInit = {}) => {
    const token = typeof window !== "undefined" ? localStorage.getItem("nimbus.token") : null;
    return fetch(`${API}${path}`, {
      ...init,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...init.headers,
      },
    }).then(async res=>{if(res.status===403){const body=await res.clone().json().catch(()=>null);if(body?.code==="UNDER_ATTACK")redirectForProtection();}return res;});
  },
};

/** Start a native streaming browser download without placing the session JWT in a URL.
 * The API grants a short-lived, single-use ticket for an authorized backup. */
export async function downloadBackup(id: string): Promise<void> {
  const path = "/backups/" + encodeURIComponent(id) + "/download-ticket";
  const { ticket } = await api.post<{ ticket: string }>(path);
  if (!/^[a-f0-9]{64}$/.test(ticket)) throw new Error("Invalid backup download ticket");
  const form = document.createElement("form");
  form.method = "POST";
  form.action = API + path + "/redeem";
  form.style.display = "none";
  const input = document.createElement("input");
  input.type = "hidden";
  input.name = "ticket";
  input.value = ticket;
  form.appendChild(input);
  document.body.appendChild(form);
  try { form.submit(); } finally { setTimeout(() => form.remove(), 1000); }
}

export interface SessionUser {
  id: string;
  email: string;
  username: string;
  role: "owner" | "admin" | "staff" | "customer";
  mustChangePassword?: boolean;
}

function rememberAuthenticatedSession(session: AuthSession) {
  localStorage.setItem("nimbus.token", session.token);
  localStorage.setItem("nimbus.user", JSON.stringify(session.user));
  // Only after a complete server-issued session, never during OTP verification.
  try { sessionStorage.setItem(DISCORD_SETUP_OFFER_KEY, session.user.id); } catch { /* optional UI */ }
}

export async function login(identifier: string, password: string): Promise<{ token: string; user: SessionUser; redirect: string }> {
  const res = await api.post<{ token: string; user: SessionUser; redirect: string }>("/auth/login", {
    identifier,
    password,
  });
  rememberAuthenticatedSession(res);
  return res;
}

export async function firebaseLogin(email: string, password: string, captchaToken?: string, termsVersion?: string, onEmailOtp?:EmailOtpHandler): Promise<AuthSession> {
  const localOwnerLogin = async () => {
    const session = await api.post<{ token: string; user: SessionUser; redirect: string }>(
      "/auth/owner-local-bootstrap-login",
      { email, password, captchaToken, termsVersion },onEmailOtp,
    );
    rememberAuthenticatedSession(session);
    return session;
  };

  let config: { apiKey: string };
  try {
    config = await api.get<{ apiKey: string }>("/auth/firebase-config");
  } catch (err) {
    // A fresh installation has no Firebase Web config yet. Let only the
    // existing owner use the installer credentials to enter Settings once.
    if (err instanceof ApiError && err.status === 400 && err.message === "Firebase web configuration is not connected") {
      return localOwnerLogin();
    }
    throw err;
  }
  const signIn = async () => {
    const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" + encodeURIComponent(config.apiKey), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    const result = await response.json() as { idToken?: string; error?: { message?: string } };
    return { response, result };
  };
  let attempt = await signIn();
  if (!attempt.response.ok || !attempt.result.idToken) {
    // The installer seeds one local owner. This guarded, rate-limited endpoint
    // migrates only that owner once, using the same existing credentials.
    try {
      await api.post("/auth/owner-bootstrap", { email, password });
      attempt = await signIn();
    } catch {
      // Keep the original Firebase error for ordinary users.
    }
  }
  if (!attempt.response.ok || !attempt.result.idToken) {
    const reason = attempt.result.error?.message ?? "Firebase sign-in failed";
    throw new ApiError(attempt.response.status, reason.replaceAll("_", " ").toLowerCase());
  }
  const session = await api.post<{ token: string; user: SessionUser; redirect: string }>("/auth/firebase", { idToken: attempt.result.idToken, captchaToken, termsVersion },onEmailOtp);
  rememberAuthenticatedSession(session);
  return session;
}

export async function firebaseRegister(email: string, password: string, username: string, captchaToken?: string, termsVersion?: string, onEmailOtp?:EmailOtpHandler): Promise<AuthSession> {
  const config = await api.get<{ apiKey: string }>("/auth/firebase-config");
  const signUp = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=" + encodeURIComponent(config.apiKey), {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: email.trim(), password, returnSecureToken: true }),
  });
  let result = await signUp.json() as { idToken?: string; error?: { message?: string } };

  // If Firebase account creation succeeded but Nimbus rejected a username
  // (for example, it was already taken), let the same verified user retry
  // with a different username instead of getting stuck on EMAIL_EXISTS.
  if (!signUp.ok || !result.idToken) {
    const signIn = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" + encodeURIComponent(config.apiKey), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: email.trim(), password, returnSecureToken: true }),
    });
    const signedIn = await signIn.json() as { idToken?: string; error?: { message?: string } };
    if (!signIn.ok || !signedIn.idToken) {
      throw new ApiError(signUp.status, (result.error?.message ?? "Registration failed").replaceAll("_", " ").toLowerCase());
    }
    result = signedIn;
  }

  const session = await api.post<{ token: string; user: SessionUser; redirect: string }>("/auth/register", { idToken: result.idToken, username, captchaToken, termsVersion },onEmailOtp);
  rememberAuthenticatedSession(session);
  return session;
}

export async function firebaseGoogleRegister(googleIdToken: string, username?: string, password?: string, captchaToken?: string, termsVersion?: string, onEmailOtp?:EmailOtpHandler): Promise<AuthSession> {
  const config = await api.get<{ apiKey: string }>("/auth/firebase-config");
  const response = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=" + encodeURIComponent(config.apiKey), {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ postBody: "id_token=" + encodeURIComponent(googleIdToken) + "&providerId=google.com", requestUri: window.location.origin, returnSecureToken: true, returnIdpCredential: true }),
  });
  const result = await response.json() as { idToken?: string; error?: { message?: string } };
  if (!response.ok || !result.idToken) throw new ApiError(response.status, (result.error?.message ?? "Google sign-in failed").replaceAll("_", " ").toLowerCase());

  let idToken = result.idToken;
  if (username) {
    if (!password || password.length < 8) throw new ApiError(400, "Password must be at least 8 characters");
    // Add an email/password credential to the Google-authenticated Firebase account.
    const passwordResponse = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:update?key=" + encodeURIComponent(config.apiKey), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ idToken, password, returnSecureToken: true }),
    });
    const passwordResult = await passwordResponse.json() as { idToken?: string; error?: { message?: string } };
    if (!passwordResponse.ok || !passwordResult.idToken) {
      throw new ApiError(passwordResponse.status, (passwordResult.error?.message ?? "Could not set your Firebase password").replaceAll("_", " ").toLowerCase());
    }
    idToken = passwordResult.idToken;
  }

  const session = await api.post<{ token: string; user: SessionUser; redirect: string }>(
    username ? "/auth/register" : "/auth/firebase",
    username ? { idToken, username, captchaToken, termsVersion } : { idToken, captchaToken, termsVersion },onEmailOtp,
  );
  rememberAuthenticatedSession(session);
  return session;
}

export function logout() {
  localStorage.removeItem("nimbus.token");
  localStorage.removeItem("nimbus.user");
  try { sessionStorage.removeItem(DISCORD_SETUP_OFFER_KEY); } catch { /* optional UI */ }
}

export function currentUser(): SessionUser | null {
  if (typeof window === "undefined") return null;
  const raw = localStorage.getItem("nimbus.user");
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SessionUser;
  } catch {
    return null;
  }
}

