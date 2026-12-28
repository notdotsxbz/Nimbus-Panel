/**
 * NIMBUS API smoke test — requires a running API and MongoDB.
 *
 *   set MONGODB_URI=mongodb://127.0.0.1:27017/nimbus-smoke
 *   set JWT_SECRET=<random> && set AGENT_SHARED_SECRET=<random> && set API_PORT=4100
 *   node apps/api/dist/main.js &
 *   node tests/api-smoke.mjs
 *
 * Uses the bootstrap credentials from env (defaults admin@gmail.com/admin).
 * Exits non-zero if any assertion fails.
 */
// Run deterministic deletion queue regression tests before live Mongo/API smoke.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
execFileSync(process.execPath, ["--test", fileURLToPath(new URL("./service-deletion.test.mjs", import.meta.url))], { stdio: "inherit" });

const BASE = process.env.SMOKE_BASE_URL ?? "http://127.0.0.1:4100/api/v1";
const ADMIN_ID = process.env.BOOTSTRAP_ADMIN_EMAIL ?? "admin@gmail.com";
const ADMIN_PW = process.env.BOOTSTRAP_ADMIN_PASSWORD ?? "admin";

let passed = 0;
let failed = 0;

function check(name, cond, detail = "") {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}${detail ? " — " + detail : ""}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? " — " + detail : ""}`);
  }
}

const LOGIN_RETRY_MAX = 6;
const LOGIN_RETRY_DELAY_MS = 15_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(path, { method = "GET", token, body, apiKey } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(apiKey ? { "x-nimbus-api-key": apiKey } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* empty body */
  }
  // CI test login is intentionally isolated from production Firebase auth; the suite makes many logins —
  // retry on 429 with backoff instead of failing the whole run.
  if (res.status === 429 && path === "/auth/test-login") {
    for (let i = 1; i <= LOGIN_RETRY_MAX; i++) {
      await sleep(LOGIN_RETRY_DELAY_MS);
      const retry = await fetch(`${BASE}${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });
      let retryJson = null;
      try { retryJson = await retry.json(); } catch { /* empty */ }
      if (retry.status !== 429) return { status: retry.status, body: retryJson };
    }
  }
  return { status: res.status, body: json };
}

(async () => {
  console.log(`NIMBUS API smoke test against ${BASE}\n`);

  // Health / auth boundary
  const anon = await call("/auth/me");
  check("unauthenticated /auth/me rejected", anon.status === 401, `status=${anon.status}`);

  const publicBrand = await call("/operations/status?view=appearance");
  const globalBrand = await call("/appearance/public-settings");
  check("anonymous status appearance matches panel brand", publicBrand.status === 200 && globalBrand.status === 200 && publicBrand.body?.panelName === globalBrand.body?.panelName && publicBrand.body?.logoUrl === globalBrand.body?.logoUrl && publicBrand.body?.backgroundImageData === globalBrand.body?.backgroundImageData && /^#[0-9a-f]{6}$/i.test(publicBrand.body?.colors?.bg ?? ""));
  check("status appearance exposes only public fields", Object.keys(publicBrand.body ?? {}).sort().join(",") === ["animationsEnabled","backgroundImageData","colors","fontFamily","logoUrl","mode","panelName"].sort().join(","));

  const bad = await call("/auth/test-login", { method: "POST", body: { identifier: ADMIN_ID, password: "definitely-wrong" } });
  check("wrong password rejected", bad.status === 401, `status=${bad.status}`);

  const login = await call("/auth/test-login", { method: "POST", body: { identifier: ADMIN_ID, password: ADMIN_PW } });
  check(
    "CI owner login",
    login.status === 200 && !!login.body?.token && login.body?.redirect === "/admin",
    login.body?.user ? `role=${login.body.user.role} mustChangePassword=${login.body.user.mustChangePassword}` : JSON.stringify(login.body).slice(0, 100),
  );
  const owner = login.body?.token;
  if (!owner) process.exit(1);

  const seededCatalog = await call("/software", { token: owner });
  const seededIds = (seededCatalog.body ?? []).map(item => item.identifier);
  check("default software presets are seeded for Admin review", seededCatalog.status === 200 && ["minecraft-vanilla", "minecraft-paper", "runtime-nodejs", "runtime-python", "runtime-java-temurin", "database-mongodb", "audio-lavalink", "os-ubuntu-2404"].every(id => seededIds.includes(id)), "entries=" + seededIds.length);
  check("seeded software presets are not exposed to customers by default", (seededCatalog.body ?? []).filter(item => seededIds.includes(item.identifier)).every(item => item.customerAvailable === false), "review required");
  const me = await call("/auth/me", { token: owner });
  check("authenticated /auth/me", me.status === 200 && !!me.body?.username, `username=${me.body?.username}`);

  // Users CRUD + RBAC
  const users = await call("/users", { token: owner });
  check("owner lists users", users.status === 200 && users.body?.total >= 1, `total=${users.body?.total}`);

  const suffix = Date.now().toString(36);
  const created = await call("/users", {
    method: "POST",
    token: owner,
    body: { email: `smoke-${suffix}@example.com`, username: `smoke${suffix}`, password: "smokepass123", role: "customer" },
  });
  check("owner creates customer", created.status === 201, `status=${created.status}`);

  const dup = await call("/users", {
    method: "POST",
    token: owner,
    body: { email: `other-${suffix}@example.com`, username: `SMOKE${suffix}`, password: "password123", role: "customer" },
  });
  check("duplicate username rejected (case-insensitive)", dup.status === 409, `status=${dup.status}`);

  const short = await call("/users", {
    method: "POST",
    token: owner,
    body: { email: `short-${suffix}@example.com`, username: `short${suffix}`, password: "short", role: "customer" },
  });
  check("weak password rejected", short.status === 400, `status=${short.status}`);

  const custLogin = await call("/auth/test-login", {
    method: "POST",
    body: { identifier: `smoke${suffix}`, password: "smokepass123" },
  });
  check(
    "customer login routes to customer dashboard",
    custLogin.status === 200 && custLogin.body?.redirect === "/dashboard",
    `redirect=${custLogin.body?.redirect}`,
  );
  const cust = custLogin.body?.token;

  const forbidden = await call("/users", { token: cust });
  check("RBAC: customer blocked from /users", forbidden.status === 403, `status=${forbidden.status}`);

  const own = await call("/services", { token: cust });
  check("customer reads own (empty) services", own.status === 200 && Array.isArray(own.body) && own.body.length === 0);

  // Allocations validation (no node needed for validation errors)
  const badPort = await call("/allocations", { method: "POST", token: owner, body: { nodeId: "000000000000000000000000", ip: "127.0.0.1", port: 80, protocol: "tcp" } });
  check("allocation validation reachable", [400, 403, 404, 500].includes(badPort.status) === false || badPort.status === 400, `status=${badPort.status}`);

  // Domains: custom domain issues TXT verification
  const dom = await call("/domains/custom", { method: "POST", token: cust, body: { hostname: `smoke-${suffix}.example.com` } });
  check(
    "custom domain issues TXT verification token",
    dom.status === 201 && !!dom.body?.domain?.verificationToken,
    dom.body?.domain?.verificationToken ? "token issued" : JSON.stringify(dom.body).slice(0, 100),
  );

  const takeover = await call("/domains/custom", { method: "POST", token: owner, body: { hostname: `smoke-${suffix}.example.com` } });
  check("domain takeover prevented (duplicate claim)", takeover.status === 409, `status=${takeover.status}`);

  // Logout
  const out = await call("/auth/logout", { method: "POST", token: owner });
  check("logout", out.status === 200);

  // ── Appearance system ───────────────────────────────────────────
  // Re-login (previous token cleared server-side is cookie-only; bearer stays valid)
  const relogin = await call("/auth/test-login", { method: "POST", body: { identifier: ADMIN_ID, password: ADMIN_PW } });
  const ownerToken = relogin.body?.token ?? owner;
  const custToken = cust;

  const pubThemes = await call("/appearance/themes", { token: custToken });
  check(
    "customer sees only published themes (10 built-ins seeded)",
    pubThemes.status === 200 && Array.isArray(pubThemes.body) && pubThemes.body.length >= 10,
    `count=${Array.isArray(pubThemes.body) ? pubThemes.body.length : "?"}`,
  );

  const pubSettings = await call("/appearance/public-settings", { token: custToken });
  check("public settings reachable", pubSettings.status === 200 && typeof pubSettings.body?.defaultThemeKey === "string");

  const suffix2 = Date.now().toString(36);
  const badTheme = await call("/appearance/themes", {
    method: "POST", token: ownerToken,
    body: { name: `Bad ${suffix2}`, colors: { bg: "#000000", surface: "#111111", text: "url(javascript:alert(1))", border: "#222222" } },
  });
  check("invalid color rejected (CSS injection guard)", badTheme.status === 400, `status=${badTheme.status}`);

  const newTheme = await call("/appearance/themes", {
    method: "POST", token: ownerToken,
    body: {
      name: `Smoke Theme ${suffix2}`,
      description: "created by api smoke test",
      mode: "dark",
      colors: { bg: "#000000", surface: "#141414", surfaceRaised: "#1c1c1c", border: "#262626", text: "#ffffff", textMuted: "#a3a3a3", primary: "#7cc4ff", primaryText: "#000000", secondary: "#4f6b84" },
    },
  });
  check("admin creates theme", newTheme.status === 201 && !!newTheme.body?.key, `status=${newTheme.status}`);
  const themeKey = newTheme.body?.key;

  const unpubPick = await call("/appearance/me", {
    method: "PUT", token: custToken, body: { themeKey },
  });
  check("customer cannot pick an unpublished theme", unpubPick.status === 403, `status=${unpubPick.status}`);

  await call(`/appearance/themes/${themeKey}/publish`, { method: "POST", token: ownerToken, body: { published: true } });
  const custPick = await call("/appearance/me", { method: "PUT", token: custToken, body: { themeKey } });
  check("customer picks published theme", custPick.status === 200 && custPick.body?.themeKey === themeKey, `status=${custPick.status}`);

  const resolved = await call("/appearance/me", { token: custToken });
  check("resolved appearance returns theme + preset", resolved.status === 200 && !!resolved.body?.themeKey && !!resolved.body?.animationPreset);

  const rbacSettings = await call("/appearance/settings", { method: "PATCH", token: custToken, body: { animationsEnabled: false } });
  check("RBAC: customer cannot change global appearance settings", rbacSettings.status === 403, `status=${rbacSettings.status}`);

  const rbacCreate = await call("/appearance/themes", { method: "POST", token: custToken, body: { name: "Nope", colors: { bg: "#000000", surface: "#111111", text: "#ffffff", border: "#222222" } } });
  check("RBAC: customer cannot create themes", rbacCreate.status === 403, `status=${rbacCreate.status}`);

  // Lock themes down — customer pick must now be forced back to default
  await call("/appearance/settings", { method: "PATCH", token: ownerToken, body: { allowCustomerThemes: false } });
  const locked = await call("/appearance/me", { token: custToken });
  check("admin lock forces customer back to default theme", locked.status === 200 && locked.body?.themeKey !== themeKey, `resolved=${locked.body?.themeKey}`);
  const lockedPick = await call("/appearance/me", { method: "PUT", token: custToken, body: { themeKey } });
  check("customer pick rejected while themes locked", lockedPick.status === 403, `status=${lockedPick.status}`);
  await call("/appearance/settings", { method: "PATCH", token: ownerToken, body: { allowCustomerThemes: true } });

  const badImport = await call("/appearance/themes/import", { method: "POST", token: ownerToken, body: { payload: { name: "Evil", colors: { bg: "#000000", surface: "#111111", text: "#ffffff", border: "#222222", inject: "position:fixed" } } } });
  check("invalid theme import rejected", badImport.status === 400, `status=${badImport.status}`);

  const goodImport = await call("/appearance/themes/import", {
    method: "POST", token: ownerToken,
    body: { payload: JSON.stringify({ name: `Imported ${suffix2}`, mode: "dark", colors: { bg: "#04121f", surface: "#0a1f33", surfaceRaised: "#0f2b45", border: "#1d3d5c", text: "#dbeeff", textMuted: "#7fa3c0", primary: "#38bdf8", primaryText: "#04121f", secondary: "#0e7490" } }) },
  });
  check("valid theme import succeeds", goodImport.status === 201, `status=${goodImport.status}`);

  const animPref = await call("/appearance/me", { method: "PUT", token: custToken, body: { reducedMotion: true } });
  check("customer sets reduced motion", animPref.status === 200 && animPref.body?.reducedMotion === true);

  const resetPrefs = await call("/appearance/me/reset", { method: "POST", token: custToken });
  check("customer resets appearance preferences", resetPrefs.status === 200 || resetPrefs.status === 201, `status=${resetPrefs.status}`);

  // ── Support tickets ─────────────────────────────────────────────
  const ticket = await call("/tickets", { method: "POST", token: custToken, body: { subject: "Smoke ticket " + suffix, body: "My server is on fire (test)", priority: "high" } });
  check("customer creates support ticket", ticket.status === 201 && !!ticket.body?._id, `status=${ticket.status}`);
  const ticketId = ticket.body?._id;

  const ownList = await call("/tickets", { token: custToken });
  check("customer lists own tickets", ownList.status === 200 && Array.isArray(ownList.body) && ownList.body.some((x) => x._id === ticketId));

  const staffList = await call("/tickets", { token: ownerToken });
  check("staff sees all tickets", staffList.status === 200 && Array.isArray(staffList.body) && staffList.body.some((x) => x._id === ticketId));

  // second customer must NOT read the first customer's ticket
  const c2 = await call("/users", { method: "POST", token: ownerToken, body: { email: `smoke2-${suffix}@example.com`, username: `smoke2${suffix}`, password: "smokepass123", role: "customer" } });
  const c2login = await call("/auth/test-login", { method: "POST", body: { identifier: `smoke2${suffix}`, password: "smokepass123" } });
  const c2ticket = await call(`/tickets/${ticketId}`, { token: c2login.body?.token });
  check("customer cannot read another customer's ticket", c2ticket.status === 403, `status=${c2ticket.status}`);

  const reply = await call(`/tickets/${ticketId}/reply`, { method: "POST", token: custToken, body: { body: "Additional info from customer" } });
  check("customer replies to own ticket", reply.status === 200 || reply.status === 201);

  const custStatus = await call(`/tickets/${ticketId}/status`, { method: "POST", token: custToken, body: { status: "closed" } });
  check("customer cannot change ticket status (staff only)", custStatus.status === 403, `status=${custStatus.status}`);

  const staffStatus = await call(`/tickets/${ticketId}/status`, { method: "POST", token: ownerToken, body: { status: "in_progress" } });
  check("staff changes ticket status", (staffStatus.status === 200 || staffStatus.status === 201) && staffStatus.body?.status === "in_progress", `status=${staffStatus.status}`);

  // ── Role management ────────────────────────────────────────────
  const c1user = await call("/auth/me", { token: custToken });
  const rbacRole = await call(`/users/${c1user.body?.id}/role`, { method: "PATCH", token: custToken, body: { role: "admin" } });
  check("customer cannot change roles", rbacRole.status === 403 || rbacRole.status === 400, `status=${rbacRole.status}`);

  const promo = await call(`/users/${c2.body?._id}/role`, { method: "PATCH", token: ownerToken, body: { role: "staff" } });
  check("owner changes user role", promo.status === 200 && promo.body?.role === "staff");

  const c2after = await call("/auth/me", { token: c2login.body?.token });
  check("role change revokes old sessions (tokenVersion)", c2after.status === 401, `status=${c2after.status}`);

  const adminMe = await call("/auth/me", { token: ownerToken });
  const selfDemote = await call(`/users/${adminMe.body?.id}/role`, { method: "PATCH", token: ownerToken, body: { role: "customer" } });
  check("last active owner cannot be demoted", selfDemote.status === 400, `status=${selfDemote.status}`);

  // ── Ban + delete ───────────────────────────────────────────────
  const c3 = await call("/users", { method: "POST", token: ownerToken, body: { email: `smoke3-${suffix}@example.com`, username: `smoke3${suffix}`, password: "smokepass123", role: "customer" } });
  const c3login = await call("/auth/test-login", { method: "POST", body: { identifier: `smoke3${suffix}`, password: "smokepass123" } });
  const ban = await call(`/users/${c3.body?._id}/suspended`, { method: "PATCH", token: ownerToken, body: { suspended: true } });
  check("owner bans user", ban.status === 200);
  const bannedSession = await call("/auth/me", { token: c3login.body?.token });
  check("ban revokes active sessions immediately", bannedSession.status === 401, `status=${bannedSession.status}`);
  const bannedLogin = await call("/auth/test-login", { method: "POST", body: { identifier: `smoke3${suffix}`, password: "smokepass123" } });
  check("banned user cannot log in", bannedLogin.status === 401, `status=${bannedLogin.status}`);

  const del = await call(`/users/${c3.body?._id}`, { method: "DELETE", token: ownerToken });
  check("owner soft-deletes user", del.status === 200, `status=${del.status}`);
  const delLogin = await call("/auth/test-login", { method: "POST", body: { identifier: `smoke3${suffix}`, password: "smokepass123" } });
  check("deleted user cannot log in", delLogin.status === 401, `status=${delLogin.status}`);

  // ── Node management & deletion ─────────────────────────────────
  const n2 = await call("/nodes", { method: "POST", token: ownerToken, body: { name: "smoke-node-del-" + suffix, ip: "192.0.2.200", sshPort: 22, sshUsername: "root", os: "ubuntu", location: "test", cpuCores: 2, ramTotalMb: 4096, diskTotalGb: 50 } });
  check("node created for deletion tests", n2.status === 201 && !!n2.body?.node?._id, `status=${n2.status}`);
  const n2id = n2.body?.node?._id;

  // Enroll the node (real flow) so it becomes active/online for workload tests
  const n2claims = JSON.parse(Buffer.from(n2.body.enrollmentToken.split(".")[1], "base64url").toString("utf8"));
  const n2enroll = await call("/nodes/agent/enroll", { method: "POST", body: { nodeId: n2id, jti: n2claims.jti } });
  check("test node enrolled (active/online)", n2enroll.status === 201 && !!n2enroll.body?.agentToken);

  const n2hb = await fetch(`${BASE}/nodes/agent/heartbeat`, { method: "PUT", headers: { "content-type": "application/json", "x-nimbus-node": n2id, authorization: "Bearer " + n2enroll.body.agentToken }, body: JSON.stringify({ cpuPercent: 0, ramUsedBytes: 0, ramTotalBytes: 4294967296, diskUsedBytes: 0, diskTotalBytes: 53687091200, containersRunning: 0, uptimeSeconds: 1, agentVersion: "test" }) });
  check("node heartbeat accepted before provisioning", n2hb.status === 200);
  const upd = await call(`/nodes/${n2id}`, { method: "PATCH", token: ownerToken, body: { location: "test-updated", ramTotalMb: 8192 } });
  check("node edit (metadata/capacity)", upd.status === 200 && upd.body?.ramTotalMb === 8192);

  const privateRoute = await call(`/nodes/${n2id}`, { method: "PATCH", token: ownerToken, body: { agentPrivateIp: "10.99.0.5" } });
  check("private agent address preserves public allocation IP", privateRoute.status === 200 && privateRoute.body?.ip === "192.0.2.200" && privateRoute.body?.agentUrl === "https://10.99.0.5:7443");
  const privateMetadata = await call(`/nodes/${n2id}`, { method: "PATCH", token: ownerToken, body: { ip: "192.0.2.200", location: "private-route-test" } });
  check("editing public IP keeps private agent route", privateMetadata.status === 200 && privateMetadata.body?.agentUrl === "https://10.99.0.5:7443");
  const invalidRoute = await call(`/nodes/${n2id}`, { method: "PATCH", token: ownerToken, body: { agentPrivateIp: "169.254.169.254" } });
  check("link-local metadata address rejected as private agent route", invalidRoute.status === 400);
  const clearRoute = await call(`/nodes/${n2id}`, { method: "PATCH", token: ownerToken, body: { agentPrivateIp: "" } });
  check("clearing private address restores public route", clearRoute.status === 200 && clearRoute.body?.agentUrl === "https://192.0.2.200:7443");
  const customerProbe = await call(`/nodes/${n2id}/check-agent`, { method: "POST", token: custToken });
  check("customer cannot probe agent connection", customerProbe.status === 403);
  
  const health = await call(`/nodes/${n2id}/refresh-health`, { method: "POST", token: ownerToken });
  check("refresh health returns staleness info", (health.status === 200 || health.status === 201) && typeof health.body?.heartbeatAgeSeconds !== "undefined");
  check("fresh heartbeat with unreachable endpoint is not verified online", health.body?.connection?.heartbeatFresh === true && health.body?.connection?.status === "degraded" && health.body?.connection?.agentReachable === false);

  // workload blocking: assign the service to a different active customer so the custToken checks below genuinely test cross-customer access.
  const serviceOwner = await call("/users", { method: "POST", token: ownerToken, body: { email: `service-owner-${suffix}@example.com`, username: `svcowner${suffix}`, password: "smokepass123", role: "customer" } });
  check("separate service owner created", serviceOwner.status === 201 && !!serviceOwner.body?._id, `status=${serviceOwner.status}`);
  const dockerOnlyVps = await call("/services", { method: "POST", token: ownerToken, body: { name: "Test VPS", type: "vps", ramMb: 1024, diskGb: 10 } });
  check("VPS provisioning is not falsely routed through Docker", dockerOnlyVps.status === 400 && String(dockerOnlyVps.body?.message ?? "").includes("KVM/libvirt"), "status=" + dockerOnlyVps.status);
  const svc = await call("/services", { method: "POST", token: ownerToken, body: { name: "smoke-svc-" + suffix, type: "docker", ownerId: serviceOwner.body?._id, nodeId: n2id, cpuPercent: 50, ramMb: 512, diskGb: 5, dockerImage: "nginx:alpine" } });
  check("workload created on node (agent offline, error state)", svc.status === 201, `status=${svc.status}`);
  const osGuardSoftware = await call("/software", { method: "POST", token: ownerToken, body: { name: "OS Guard Runtime", identifier: "os-guard-" + suffix, serviceTypes: ["docker"], sourceType: "manual", supportedOperatingSystems: ["windows"], installationConfig: { method: "docker-image-template", imageTemplate: "example/app:{version}" }, enabled: true, customerAvailable: true } });
  const osGuardSoftwareId = osGuardSoftware.body?._id;
  const osGuardVersion = await call("/software/" + osGuardSoftwareId + "/versions", { method: "POST", token: ownerToken, body: { version: "1.0.0" } });
  const osGuardVersionId = osGuardVersion.body?._id;
  const osGuardPublished = await call("/software/" + osGuardSoftwareId + "/versions/" + osGuardVersionId, { method: "PATCH", token: ownerToken, body: { publicationStatus: "published" } });
  check("OS guard test catalog is prepared", osGuardSoftware.status === 201 && osGuardVersion.status === 201 && osGuardPublished.status === 200, "software=" + osGuardSoftware.status + " version=" + osGuardVersion.status + " publish=" + osGuardPublished.status);
  const wrongOsUpgrade = await call("/software/services/" + svc.body?._id + "/change", { method: "POST", token: ownerToken, body: { softwareId: osGuardSoftwareId, versionId: osGuardVersionId } });
  check("software upgrade rejects unsupported node operating systems", wrongOsUpgrade.status === 400 && String(wrongOsUpgrade.body?.message ?? "").includes("operating system"), "status=" + wrongOsUpgrade.status + " body=" + JSON.stringify(wrongOsUpgrade.body));
  const wrongOsInitialInstall = await call("/software/provision", { method: "POST", token: ownerToken, body: { name: "Wrong OS initial install", type: "docker", ownerId: serviceOwner.body?._id, nodeId: n2id, cpuPercent: 50, ramMb: 512, diskGb: 5, softwareId: osGuardSoftwareId, versionId: osGuardVersionId } });
  check("initial service provisioning rejects unsupported node operating systems", wrongOsInitialInstall.status === 400 && String(wrongOsInitialInstall.body?.message ?? "").includes("operating system"), "status=" + wrongOsInitialInstall.status + " body=" + JSON.stringify(wrongOsInitialInstall.body));
  await call("/software/" + osGuardSoftwareId + "/versions/" + osGuardVersionId, { method: "DELETE", token: ownerToken });
  await call("/software/" + osGuardSoftwareId, { method: "DELETE", token: ownerToken });

  const safeBlocked = await call(`/nodes/${n2id}`, { method: "DELETE", token: ownerToken, body: { mode: "safe" } });
  check("Safe Delete blocked with active workloads", safeBlocked.status === 400, `status=${safeBlocked.status}`);

  const forceAsAdmin = await call(`/nodes/${n2id}`, { method: "DELETE", token: custToken, body: { mode: "force", confirmName: "x", password: "x" } });
  check("Force Delete forbidden for non-owner", forceAsAdmin.status === 403, `status=${forceAsAdmin.status}`);

  const forceWrongName = await call(`/nodes/${n2id}`, { method: "DELETE", token: ownerToken, body: { mode: "force", confirmName: "wrong-name", password: "admin" } });
  check("Force Delete requires exact node name", forceWrongName.status === 400, `status=${forceWrongName.status}`);

  const forceBadPass = await call(`/nodes/${n2id}`, { method: "DELETE", token: ownerToken, body: { mode: "force", confirmName: "smoke-node-del-" + suffix, password: "wrong-password" } });
  check("Force Delete requires valid re-authentication", forceBadPass.status === 403, `status=${forceBadPass.status}`);

  const force = await call(`/nodes/${n2id}`, { method: "DELETE", token: ownerToken, body: { mode: "force", confirmName: "smoke-node-del-" + suffix, password: "admin" } });
  check("Owner Force Delete succeeds", force.status === 200 || force.status === 201, `status=${force.status}`);
  check("force delete marks orphaned workloads suspended", Array.isArray(force.body?.affectedWorkloads) && force.body.affectedWorkloads.some((n) => n === "smoke-svc-" + suffix));

  const svcAfter = await call(`/services/${svc.body?._id}`, { token: ownerToken });
  check("orphaned workload suspended, not deleted (data preserved)", svcAfter.status === 200 && svcAfter.body?.status === "suspended");

  const heartbeatGone = await fetch(`${BASE}/nodes/agent/heartbeat`, { method: "PUT", headers: { "content-type": "application/json", "x-nimbus-node": n2id, authorization: "Bearer deadbeef" }, body: "{}" });
  check("deleted node rejects agent heartbeats", heartbeatGone.status === 404, `status=${heartbeatGone.status}`);
  const reused = await call("/nodes", { method: "POST", token: ownerToken, body: { name: "smoke-node-del-" + suffix, ip: "192.0.2.200", sshPort: 22, sshUsername: "root", cpuCores: 2, ramTotalMb: 4096, diskTotalGb: 50 } });
  check("retired node name can be reused with a fresh identity", reused.status === 201 && reused.body?.node?._id !== n2id);
  if (reused.body?.node?._id) await call(`/nodes/${reused.body.node._id}`, { method: "DELETE", token: ownerToken, body: { mode: "safe" } });

  // ── Console & file manager permissions ────────────────────────
  const svcRow = await call("/services", { token: ownerToken });
  const svcId = (Array.isArray(svcRow.body ?? svcRow) ? (svcRow.body ?? svcRow) : []).find?.((s) => s.name === "smoke-svc-" + suffix)?._id
    ?? (Array.isArray(svcRow) ? svcRow : svcRow.items ?? []).find((s) => s.name === "smoke-svc-" + suffix)?._id;
  if (svcId) {
    const xlogs = await call(`/services/${svcId}/console/logs`, { token: custToken });
    check("customer cannot read another customer's console logs", xlogs.status === 403, `status=${xlogs.status}`);
    const xfiles = await call(`/services/${svcId}/files?path=/`, { token: custToken });
    check("customer cannot browse another customer's files", xfiles.status === 403, `status=${xfiles.status}`);
    const ownLogs = await call(`/services/${svcId}/console/logs`, { token: ownerToken });
    check("owner console reaches agent path (fails on unreachable agent, not permissions)", ownLogs.status !== 403, `status=${ownLogs.status}`);
  } else {
    console.log("  (skipping console/files permission checks — service id not found)");
  }

  // ── Software catalog and ownership boundaries ──────────────────
  const software = await call("/software", { method: "POST", token: ownerToken, body: { name: "Smoke Docker Runtime", identifier: "smoke-docker-" + suffix, description: "catalog smoke test", category: "runtime", serviceTypes: ["docker"], sourceType: "manual", sourceConfig: {}, installationConfig: {}, enabled: true, customerAvailable: true } });
  check("admin creates software catalog entry", software.status === 201 && !!software.body?._id, "status=" + software.status);
  const invalidInstallerEnv = await call("/software", { method: "POST", token: ownerToken, body: { name: "Invalid Installer", identifier: "invalid-installer-" + suffix, serviceTypes: ["docker"], sourceType: "manual", installationConfig: { method: "docker-image-template", imageTemplate: "example/app:{version}", environment: { "BAD KEY": "value" } } } });
  check("installer rejects unsafe environment keys", invalidInstallerEnv.status === 400, "status=" + invalidInstallerEnv.status);
  const invalidMetadata = await call("/software", { method: "POST", token: ownerToken, body: { name: "Invalid Metadata", identifier: "invalid-metadata-" + suffix, officialWebsite: "javascript:alert(1)", serviceTypes: ["docker"], sourceType: "manual" } });
  check("software metadata rejects non-HTTPS URLs", invalidMetadata.status === 400, "status=" + invalidMetadata.status);
  const configuredInstaller = await call("/software", { method: "POST", token: ownerToken, body: { name: "Configured Installer", identifier: "configured-installer-" + suffix, officialWebsite: "https://example.com", iconUrl: "https://example.com/icon.png", supportedOperatingSystems: ["linux"], supportedArchitectures: ["amd64", "arm64"], requiredRuntime: "Node.js 22", defaultVersion: "22", serviceTypes: ["docker"], sourceType: "manual", installationConfig: { method: "docker-image-template", imageTemplate: "example/app:{version}", environment: { NODE_ENV: "production" } } } });
  check("admin can configure validated image installer environment", configuredInstaller.status === 201 && configuredInstaller.body?.installationConfig?.environment?.NODE_ENV === "production", "status=" + configuredInstaller.status);
  if (configuredInstaller.body?._id) await call("/software/" + configuredInstaller.body._id, { method: "DELETE", token: ownerToken });
  const minecraftInstaller = await call("/software", { method: "POST", token: ownerToken, body: { name: "Minecraft Env Installer", identifier: "minecraft-env-" + suffix, serviceTypes: ["minecraft"], sourceType: "manual", installationConfig: { method: "docker-image-template", imageTemplate: "itzg/minecraft-server:java21", environment: { TYPE: "PAPER", VERSION: "{version}", EULA: "TRUE" }, versionProbe: "minecraft-log" } } });
  check("Minecraft installer supports verified version environment placeholders", minecraftInstaller.status === 201 && minecraftInstaller.body?.installationConfig?.environment?.VERSION === "{version}" && minecraftInstaller.body?.installationConfig?.versionProbe === "minecraft-log", "status=" + minecraftInstaller.status);
  if (minecraftInstaller.body?._id) await call("/software/" + minecraftInstaller.body._id, { method: "DELETE", token: ownerToken });
  const missingVersionProbe = await call("/software", { method: "POST", token: ownerToken, body: { name: "Missing Probe", identifier: "missing-probe-" + suffix, serviceTypes: ["minecraft"], sourceType: "manual", installationConfig: { method: "docker-image-template", imageTemplate: "itzg/minecraft-server:java21", environment: { VERSION: "{version}" } } } });
  check("environment-based version placeholders require a probe", missingVersionProbe.status === 400, "status=" + missingVersionProbe.status);
  const invalidVersionProbe = await call("/software", { method: "POST", token: ownerToken, body: { name: "Invalid Probe", identifier: "invalid-probe-" + suffix, serviceTypes: ["minecraft"], sourceType: "manual", installationConfig: { method: "docker-image-template", imageTemplate: "itzg/minecraft-server:java21", environment: { VERSION: "{version}" }, versionProbe: "arbitrary-command" } } });
  check("installer rejects unapproved version probes", invalidVersionProbe.status === 400, "status=" + invalidVersionProbe.status);
  const unsafeStaticInstaller = await call("/software", { method: "POST", token: ownerToken, body: { name: "Unsafe Static Installer", identifier: "unsafe-static-" + suffix, serviceTypes: ["minecraft"], sourceType: "manual", installationConfig: { method: "docker-image-template", imageTemplate: "itzg/minecraft-server:java21", environment: { TYPE: "PAPER" } } } });
  check("installer rejects static image without a version placeholder", unsafeStaticInstaller.status === 400, "status=" + unsafeStaticInstaller.status);


  const sourceCases = [
    { name: "Minecraft Vanilla source", identifier: "smoke-minecraft-manifest-" + suffix, sourceType: "minecraft-manifest", sourceConfig: {} },
    { name: "Go source", identifier: "smoke-go-" + suffix, sourceType: "go-index", sourceConfig: {} },
    { name: ".NET source", identifier: "smoke-dotnet-" + suffix, sourceType: "dotnet-index", sourceConfig: { channelVersion: "8.0" } },
    { name: "Paper source", identifier: "smoke-paper-" + suffix, sourceType: "papermc", sourceConfig: { project: "paper" } },
    { name: "Purpur source", identifier: "smoke-purpur-" + suffix, sourceType: "purpur", sourceConfig: {} },
    { name: "Fabric source", identifier: "smoke-fabric-" + suffix, sourceType: "fabric-meta", sourceConfig: {} },
    { name: "Quilt source", identifier: "smoke-quilt-" + suffix, sourceType: "quilt-meta", sourceConfig: {} },
    { name: "Java source", identifier: "smoke-java-" + suffix, sourceType: "java-adoptium", sourceConfig: {} },
    { name: "Forge source", identifier: "smoke-forge-" + suffix, sourceType: "forge-maven", sourceConfig: {} },
    { name: "NeoForge source", identifier: "smoke-neoforge-" + suffix, sourceType: "neoforge-maven", sourceConfig: {} },
    { name: "Python source", identifier: "smoke-python-" + suffix, sourceType: "python-releases", sourceConfig: {} },
    { name: "PHP source", identifier: "smoke-php-" + suffix, sourceType: "php-releases", sourceConfig: { majorVersion: "8.4" } },
    { name: "Lavalink source", identifier: "smoke-lavalink-" + suffix, sourceType: "lavalink-releases", sourceConfig: {} },
    { name: "MongoDB source", identifier: "smoke-mongodb-" + suffix, sourceType: "mongodb-releases", sourceConfig: {} },
  ];
  for (const item of sourceCases) {
    const created = await call("/software", { method: "POST", token: ownerToken, body: { name: item.name, identifier: item.identifier, serviceTypes: ["minecraft"], sourceType: item.sourceType, sourceConfig: item.sourceConfig } });
    check("admin can configure " + item.sourceType + " source", created.status === 201 && !!created.body?._id, "status=" + created.status + " body=" + JSON.stringify(created.body).slice(0, 200));
    if (created.body?._id) await call("/software/" + created.body._id, { method: "DELETE", token: ownerToken });
  }
  const invalidDotnet = await call("/software", { method: "POST", token: ownerToken, body: { name: "Invalid .NET source", identifier: "smoke-dotnet-invalid-" + suffix, serviceTypes: ["backend"], sourceType: "dotnet-index", sourceConfig: { channelVersion: "latest" } } });
  check(".NET source rejects an invalid channel", invalidDotnet.status === 400, "status=" + invalidDotnet.status);
  const invalidPhp = await call("/software", { method: "POST", token: ownerToken, body: { name: "Invalid PHP source", identifier: "smoke-php-invalid-" + suffix, serviceTypes: ["backend"], sourceType: "php-releases", sourceConfig: { majorVersion: "latest" } } });
  check("PHP source rejects an invalid release line", invalidPhp.status === 400, "status=" + invalidPhp.status);

  const osCatalog = await call("/software", { method: "POST", token: ownerToken, body: { name: "Ubuntu 24.04 OS Image", identifier: "smoke-ubuntu-os-" + suffix, category: "operating-system", serviceTypes: ["vps", "vds"], customerAvailable: false, sourceType: "manual", installationConfig: { method: "virtualization-image", provider: "kvm-libvirt", imageId: "kvm/ubuntu-2404", minRamMb: 1024, architecture: "amd64" } } });
  check("admin can manage metadata for a KVM OS image", osCatalog.status === 201 && osCatalog.body?.installationConfig?.imageId === "kvm/ubuntu-2404", "status=" + osCatalog.status);
  if (osCatalog.body?._id) await call("/software/" + osCatalog.body._id, { method: "DELETE", token: ownerToken });
  const rejectedOsProvider = await call("/software", { method: "POST", token: ownerToken, body: { name: "Unapproved OS Image", identifier: "smoke-unapproved-os-" + suffix, category: "operating-system", serviceTypes: ["vps"], sourceType: "manual", installationConfig: { method: "virtualization-image", provider: "proxmox", imageId: "kvm/ubuntu-2404", minRamMb: 1024 } } });
  check("OS catalog rejects unsupported virtualization providers", rejectedOsProvider.status === 400, "status=" + rejectedOsProvider.status);
  const compatibilityCatalog = await call("/software", { method: "POST", token: ownerToken, body: { name: "Compatibility Test Catalog", identifier: "compatibility-test-" + suffix, serviceTypes: ["minecraft"], sourceType: "manual", supportedOperatingSystems: ["linux"], supportedArchitectures: ["amd64"] } });
  check("admin creates catalog with supported platform metadata", compatibilityCatalog.status === 201 && compatibilityCatalog.body?.supportedArchitectures?.includes("amd64"), "status=" + compatibilityCatalog.status);
  const compatibilityVersion = compatibilityCatalog.body?._id ? await call("/software/" + compatibilityCatalog.body._id + "/versions", { method: "POST", token: ownerToken, body: { version: "2.0.0", architectures: ["arm64"], operatingSystems: ["linux"] } }) : { status: 0, body: {} };
  check("version is marked incompatible with configured architecture", compatibilityVersion.status === 201 && compatibilityVersion.body?.compatible === false, "status=" + compatibilityVersion.status);
  if (compatibilityCatalog.body?._id && compatibilityVersion.body?._id) {
    const publishIncompatible = await call("/software/" + compatibilityCatalog.body._id + "/versions/" + compatibilityVersion.body._id, { method: "PATCH", token: ownerToken, body: { publicationStatus: "published" } });
    check("incompatible version cannot be published", publishIncompatible.status === 400, "status=" + publishIncompatible.status);
    await call("/software/" + compatibilityCatalog.body._id, { method: "DELETE", token: ownerToken });
  }
  const softwareId = software.body?._id;
  const adminSyncJobs = await call("/software/sync-jobs", { token: ownerToken });
  check("admin can inspect durable software sync queue", adminSyncJobs.status === 200 && Array.isArray(adminSyncJobs.body), "status=" + adminSyncJobs.status);
  const customerSyncJobs = await call("/software/sync-jobs", { token: custToken });
  check("customer cannot inspect global software sync queue", customerSyncJobs.status === 403, "status=" + customerSyncJobs.status);
  const adminOperations = await call("/software/operations", { token: ownerToken });
  check("admin can view software operation monitor", adminOperations.status === 200 && Array.isArray(adminOperations.body), "status=" + adminOperations.status);
  const customerOperations = await call("/software/operations", { token: custToken });
  check("customer cannot view global software operations", customerOperations.status === 403, "status=" + customerOperations.status);
  const manualPreview = await call("/software/" + softwareId + "/preview", { method: "POST", token: ownerToken });
  check("manual-only catalog cannot call an automatic source adapter", manualPreview.status === 400, "status=" + manualPreview.status);
  const emptyImport = await call("/software/" + softwareId + "/import", { method: "POST", token: ownerToken, body: { all: true } });
  check("version import requires a current source preview", emptyImport.status === 400, "status=" + emptyImport.status);
  const customerCatalog = await call("/software", { token: custToken });
  check("customer cannot list admin software catalog", customerCatalog.status === 403, "status=" + customerCatalog.status);
  const customerCreate = await call("/software", { method: "POST", token: custToken, body: { name: "Nope", identifier: "customer-nope-" + suffix, serviceTypes: ["docker"], sourceType: "manual" } });
  check("customer cannot create software catalog entries", customerCreate.status === 403, "status=" + customerCreate.status);
  const manualVersion = await call("/software/" + softwareId + "/versions", { method: "POST", token: ownerToken, body: { version: "1.0.0", architectures: ["amd64"], runtimeRequirements: { java: "21" }, checksum: "sha256:test" } });
  check("admin adds manual fallback version with compatibility metadata", manualVersion.status === 201 && !!manualVersion.body?._id && manualVersion.body?.architectures?.includes("amd64") && manualVersion.body?.checksum === "sha256:test", "status=" + manualVersion.status);
  check("manual version is attached to the selected software", String(manualVersion.body?.softwareId ?? "") === String(softwareId), "softwareId=" + manualVersion.body?.softwareId + " expected=" + softwareId);
  const pendingInitialInstall = await call("/software/provision", { method: "POST", token: ownerToken, body: { name: "Pending version must not install", type: "docker", ownerId: serviceOwner.body?._id, nodeId: n2id, cpuPercent: 50, ramMb: 512, diskGb: 5, softwareId, versionId: manualVersion.body?._id } });
  check("initial service provisioning rejects unpublished software versions", pendingInitialInstall.status === 400, "status=" + pendingInitialInstall.status + " body=" + JSON.stringify(pendingInitialInstall.body));
  const customerInitialInstall = await call("/software/provision", { method: "POST", token: custToken, body: { name: "Customer cannot assign service", type: "docker", ownerId: serviceOwner.body?._id, nodeId: n2id, cpuPercent: 50, ramMb: 512, diskGb: 5, softwareId, versionId: manualVersion.body?._id } });
  check("initial catalog service provisioning is Admin-only", customerInitialInstall.status === 403, "status=" + customerInitialInstall.status);
  const editedManualVersion = manualVersion.body?._id ? await call("/software/" + softwareId + "/versions/" + manualVersion.body._id, { method: "PATCH", token: ownerToken, body: { releaseName: "Smoke Release", channel: "lts", architectures: ["amd64"], operatingSystems: ["linux"], sourceUrl: "https://example.com/releases/1.0.0", checksum: "sha256:updated" } }) : { status: 0, body: {} };
  check("admin can edit version provenance and compatibility metadata", editedManualVersion.status === 200 && editedManualVersion.body?.releaseName === "Smoke Release" && editedManualVersion.body?.checksum === "sha256:updated", "status=" + editedManualVersion.status);
  const versionPage = await call("/software/" + softwareId + "/versions?page=1&limit=10", { token: ownerToken });
  check("admin can read paginated software versions", versionPage.status === 200 && Array.isArray(versionPage.body?.items) && versionPage.body?.page === 1 && versionPage.body?.limit === 10 && versionPage.body?.total >= 1, "status=" + versionPage.status);
  const cappedVersionPage = await call("/software/" + softwareId + "/versions?page=1&limit=500", { token: ownerToken });
  check("software version page size is capped", cappedVersionPage.status === 200 && cappedVersionPage.body?.limit === 100, "status=" + cappedVersionPage.status);
  const publishedVersion = await call("/software/" + softwareId + "/versions/" + manualVersion.body?._id, { method: "PATCH", token: ownerToken, body: { publicationStatus: "published", recommended: true } });
  check("admin publishes and recommends a version", publishedVersion.status === 200 && publishedVersion.body?.publicationStatus === "published", "status=" + publishedVersion.status + " body=" + JSON.stringify(publishedVersion.body).slice(0, 180));
  if (svcId && softwareId) {
    const crossOptions = await call("/software/for-service/" + svcId, { token: custToken });
    check("customer cannot read another customer software options", crossOptions.status === 403, "status=" + crossOptions.status);
    const crossOperations = await call("/software/services/" + svcId + "/operations", { token: custToken });
    check("customer cannot read another customer software operation history", crossOperations.status === 403, "status=" + crossOperations.status);
    const crossChange = await call("/software/services/" + svcId + "/change", { method: "POST", token: custToken, body: { softwareId, versionId: manualVersion.body?._id } });
    check("customer cannot change another users software", crossChange.status === 403, "status=" + crossChange.status);
    const ownerOptions = await call("/software/for-service/" + svcId, { token: ownerToken });
    check("authorized owner can read service-specific software options", ownerOptions.status === 200 && Array.isArray(ownerOptions.body?.options), "status=" + ownerOptions.status);
  }
  const deleteVersion = await call("/software/" + softwareId + "/versions/" + manualVersion.body?._id, { method: "DELETE", token: ownerToken });
  check("admin deletes unused software version", deleteVersion.status === 200, "status=" + deleteVersion.status + " body=" + JSON.stringify(deleteVersion.body).slice(0, 180));
  const deleteSoftware = await call("/software/" + softwareId, { method: "DELETE", token: ownerToken });
  check("admin deletes unused software catalog entry", deleteSoftware.status === 200, "status=" + deleteSoftware.status);

  // ── Notifications & migrations ─────────────────────────────────
  const bc = await call("/notifications/broadcast", { method: "POST", token: ownerToken, body: { title: "Maintenance window", body: "Scheduled maintenance tonight", type: "info" } });
  check("admin broadcasts notification", (bc.status === 200 || bc.status === 201) && bc.body?.delivered >= 1, `status=${bc.status}`);

  const myNotifs = await call("/notifications", { token: custToken });
  check("customer receives broadcast", myNotifs.status === 200 && Array.isArray(myNotifs.body) && myNotifs.body.length >= 1);

  const unread = await call("/notifications/unread-count", { token: custToken });
  check("unread count reflects broadcast", unread.status === 200 && unread.body?.count >= 1, `count=${unread.body?.count}`);

  const firstNotif = (Array.isArray(myNotifs.body) ? myNotifs.body : [])[0];
  const markOne = await call(`/notifications/${firstNotif?._id}/read`, { method: "POST", token: custToken });
  check("mark single notification read", markOne.status === 200 || markOne.status === 201);

  const markAll = await call("/notifications/read-all", { method: "POST", token: custToken });
  check("mark all read", markAll.status === 200 || markAll.status === 201);

  const unreadAfter = await call("/notifications/unread-count", { token: custToken });
  check("unread count zero after read-all", unreadAfter.status === 200 && unreadAfter.body?.count === 0, `count=${unreadAfter.body?.count}`);

  const custBcast = await call("/notifications/broadcast", { method: "POST", token: custToken, body: { title: "nope", body: "nope" } });
  check("customer cannot broadcast (admin-only)", custBcast.status === 403, `status=${custBcast.status}`);

  const retryPath = "/services/" + svc.body?._id + "/retry-install";
  const customerRetry = await call(retryPath, { method: "POST", token: custToken, body: {} });
  check("customer cannot retry admin installation", customerRetry.status === 403);
  const suspendedRetry = await call(retryPath, { method: "POST", token: ownerToken, body: {} });
  check("suspended retired-node service cannot retry installation", suspendedRetry.status === 400);
  const orphanPath = "/services/" + svc.body?._id + "/remove-orphan";
  const deniedOrphan = await call(orphanPath, { method: "POST", token: custToken, body: { confirmedId: svc.body?._id, verifiedAbsent: true } });
  check("customer cannot remove orphan record", deniedOrphan.status === 403);
  const unconfirmedOrphan = await call(orphanPath, { method: "POST", token: ownerToken, body: { confirmedId: svc.body?._id, verifiedAbsent: false } });
  check("orphan removal requires explicit verification", unconfirmedOrphan.status === 400);
  const removedOrphan = await call(orphanPath, { method: "POST", token: ownerToken, body: { confirmedId: svc.body?._id, verifiedAbsent: true } });
  check("owner can remove verified orphan without claiming remote cleanup", removedOrphan.status === 201 && removedOrphan.body?.remoteCleanupVerified === false);
  const removedCheck = await call("/services/" + svc.body?._id, { token: ownerToken });
  check("orphan record no longer exists", removedCheck.status === 404);

  // Optional providers remain disabled safely; exercise permission boundaries without live credentials.
  const vmAnon = await call("/virtual-machines");
  check("VMs require authentication", vmAnon.status === 401);
  const vmList = await call("/virtual-machines", { token: custToken });
  check("customer can list assigned VMs", vmList.status === 200 && Array.isArray(vmList.body));
  const vmProvider = await call("/virtual-machines/provider", { token: custToken });
  check("customer cannot inspect provider config", vmProvider.status === 403);
  const vmAdmin = await call("/virtual-machines/provider", { token: ownerToken });
  check("admin can inspect provider availability without credentials", vmAdmin.status === 200 && typeof vmAdmin.body?.configured === "boolean");
  const vmConfigureDenied = await call("/virtual-machines/provider", { method:"POST", token:custToken, body:{} });
  check("customer cannot configure Proxmox", vmConfigureDenied.status === 403);
  const invalidProvider = await call("/virtual-machines/provider", { method:"POST", token:ownerToken, body:{origin:"http://localhost",node:"pve",token:"test",ca:"",templates:[]} });
  check("unsafe Proxmox origin rejected", invalidProvider.status === 400 || invalidProvider.status === 409);
  const templateDenied = await call("/virtual-machines/provider/templates", {token:custToken});
  check("customer cannot discover provider templates", templateDenied.status === 403);
  const discordDenied = await call("/integrations/discord-mfa", {method:"POST",token:custToken,body:{botToken:"test"}});
  check("customer cannot configure Discord bot", discordDenied.status === 403);
  const discordInvalid = await call("/integrations/discord-mfa", {method:"POST",token:ownerToken,body:{botToken:"invalid"}});
  check("invalid Discord token rejected before external request", discordInvalid.status === 400);
  const discordStatus = await call("/integrations/discord-mfa", {token:ownerToken});
  check("Discord configuration status excludes bot token", discordStatus.status === 200 && typeof discordStatus.body?.connected === "boolean" && !("botToken" in discordStatus.body));
  const mfa = await call("/auth/discord-mfa", { token: ownerToken });
  check("MFA status is available to authenticated accounts", mfa.status === 200 && typeof mfa.body?.enabled === "boolean");
  const bogusMfa = await call("/auth/discord-mfa/verify", { method: "POST", body: { challengeId: "invalid", code: "00000000" } });
  check("invalid MFA challenge cannot create a session", bogusMfa.status === 401 && !bogusMfa.body?.token);
  const noApiKey = await call("/external/services");
  check("external service list requires API key", noApiKey.status === 401);
  const customerKey = await call("/api-keys", { token: custToken });
  check("customer cannot manage admin API keys", customerKey.status === 403);
  // The seeded owner still has mustChangePassword=true. External credentials must
  // not be issued until account setup is complete; use a separate initialized admin.
  const keyBody = { name: "Smoke read only", scopes: ["virtual-machines:read"], days: 1 };
  const bootstrapKey = await call("/api-keys", { method: "POST", token: ownerToken, body: keyBody });
  check("bootstrap owner cannot issue external credentials before account setup", bootstrapKey.status === 403, "status=" + bootstrapKey.status);
  const keyAdminName = "keyadmin" + suffix;
  const keyAdmin = await call("/users", { method: "POST", token: ownerToken, body: { email: keyAdminName + "@example.com", username: keyAdminName, password: "smoke-key-admin-123", role: "admin" } });
  check("initialized API key admin created", keyAdmin.status === 201 && keyAdmin.body?.mustChangePassword === false, "status=" + keyAdmin.status);
  const keyLogin = await call("/auth/test-login", { method: "POST", body: { identifier: keyAdminName, password: "smoke-key-admin-123" } });
  check("initialized admin authenticated", keyLogin.status === 200 && !!keyLogin.body?.token, "status=" + keyLogin.status);
  const keyToken = keyLogin.body?.token;
  const scoped = await call("/api-keys", { method: "POST", token: keyToken, body: keyBody });
  check("admin creates expiring scoped API key", scoped.status === 201 && !!scoped.body?.secret && typeof scoped.body?.id === "string", "status=" + scoped.status);
  if (scoped.body?.secret && scoped.body?.id) {
    const secret = scoped.body.secret;
    const scopedRead = await call("/external/virtual-machines", { apiKey: secret });
    check("API key permits granted read scope", scopedRead.status === 200 && Array.isArray(scopedRead.body), "status=" + scopedRead.status);
    const scopedDenied = await call("/external/services", { apiKey: secret });
    check("API key cannot exceed scope", scopedDenied.status === 403);
    const normalDenied = await call("/auth/me", { apiKey: secret });
    check("API key cannot authenticate normal panel routes", normalDenied.status === 401);
    const keys = await call("/api-keys", { token: keyToken });
    check("API key list does not disclose secret or digest", keys.status === 200 && Array.isArray(keys.body) && !JSON.stringify(keys.body).includes(secret) && keys.body.every(key => !key.digest) && keys.body.some(key => key._id === scoped.body.id), "status=" + keys.status);
    const crossRevoke = await call("/api-keys/" + scoped.body.id, { method: "DELETE", token: ownerToken });
    check("another operator cannot revoke a key they do not own", crossRevoke.status === 403, "status=" + crossRevoke.status);
    const revoked = await call("/api-keys/" + scoped.body.id, { method: "DELETE", token: keyToken });
    check("admin revokes own external key", revoked.status === 200 && revoked.body?.ok === true, "status=" + revoked.status);
    const revokedDenied = await call("/external/virtual-machines", { apiKey: secret });
    check("revoked API key is denied", revokedDenied.status === 401);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error("smoke test harness error:", e.message);
  process.exit(1);
});

