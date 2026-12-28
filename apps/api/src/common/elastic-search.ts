import { createHash } from "node:crypto";

type Candidate<T> = { row: T; id: string; fields: string[] };
export const SEARCH_LIMIT = 5000;
export const normalizeSearch = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 150) : "";
export function literalSearch(value: string) { return value.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&"); }
export function elasticEnabled() { return !!process.env.ELASTICSEARCH_URL?.trim(); }

type Config = { url: string; index: string; key: string };
function config(): Config | undefined {
  const raw = process.env.ELASTICSEARCH_URL?.trim();
  if (!raw) return;
  const url = new URL(raw);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error("Invalid Elasticsearch URL");
  const index = process.env.ELASTICSEARCH_INDEX || "nimbus-search-v1";
  if (!/^[a-z0-9][a-z0-9_-]{0,80}$/.test(index)) throw new Error("Invalid Elasticsearch index");
  const key = process.env.ELASTICSEARCH_API_KEY?.trim() || "";
  if (process.env.NODE_ENV === "production" && (!key || url.protocol !== "https:")) throw new Error("Production Elasticsearch requires HTTPS and an API key");
  return { url: url.href.replace(/\/$/, ""), index, key };
}

async function request(c: Config, path: string, method: string, body?: unknown, ndjson = false) {
  const response = await fetch(c.url + "/" + c.index + path, {
    method, redirect: "error", signal: AbortSignal.timeout(4000),
    headers: { "content-type": ndjson ? "application/x-ndjson" : "application/json", ...(c.key ? { authorization: "ApiKey " + c.key } : {}) },
    ...(body === undefined ? {} : { body: ndjson ? String(body) : JSON.stringify(body) }),
  });
  const payload = await response.json();
  if (!response.ok && !(method === "PUT" && path === "" && payload?.error?.type === "resource_already_exists_exception")) throw new Error("Elasticsearch request failed");
  return payload;
}

const ready = new Set<string>();
const indexed = new Map<string, number>();
let backoffUntil = 0;
let lastCleanup = 0;
const freshness = 5 * 60_000;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
function cleanFields(fields: readonly unknown[]): string[] {
  return fields.filter((v): v is string => typeof v === "string").map(v => v.trim().slice(0, 2000)).filter(Boolean).slice(0, 12);
}

/** Search only fresh, server-authorized candidates. The index is a secondary
 * relevance cache, never a source of returned data or an authorization check.
 * A content hash prevents old versions of a record matching renamed records. */
export async function searchRows<T>(
  namespace: "users" | "services" | "software" | "plugins" | "navigation",
  rows: readonly T[], query: string, idOf: (row: T) => string, fieldsOf: (row: T) => readonly unknown[],
  preserveAll = false,
): Promise<T[]> {
  const q = normalizeSearch(query);
  if (!q || !rows.length) return [...rows];
  const candidates: Candidate<T>[] = rows.map(row => ({ row, id: idOf(row), fields: cleanFields(fieldsOf(row)) }));
  const lower = q.toLowerCase();
  const fallback = () => preserveAll ? [...rows] : candidates.filter(c => c.fields.some(v => v.toLowerCase().includes(lower))).map(c => c.row);
  if (!elasticEnabled() || rows.length > SEARCH_LIMIT || Date.now() < backoffUntil) return fallback();
  try {
    const c = config()!;
    const fingerprint = c.url + "/" + c.index;
    if (!ready.has(fingerprint)) {
      await request(c, "", "PUT", { mappings: { dynamic: "strict", properties: {
        text: { type: "text", fields: { raw: { type: "wildcard" } } }, seenAt: { type: "date" },
      } } });
      ready.add(fingerprint);
    }
    const keyed = new Map(candidates.map(v => [hash(JSON.stringify([namespace, v.id, v.fields])), v]));
    const now = Date.now();
    const pending = [...keyed].filter(([id]) => now - (indexed.get(fingerprint + id) ?? 0) > freshness);
    if (pending.length) {
      const body = pending.map(([id, v]) => JSON.stringify({ index: { _id: id } }) + "\n" + JSON.stringify({ text: v.fields, seenAt: new Date(now).toISOString() })).join("\n") + "\n";
      if (Buffer.byteLength(body) > 8 * 1024 * 1024) return fallback();
      const result = await request(c, "/_bulk?refresh=true", "POST", body, true);
      if (result.errors) throw new Error("Elasticsearch bulk indexing failed");
      if (indexed.size + pending.length > 25_000) indexed.clear();
      for (const [id] of pending) indexed.set(fingerprint + id, now);
    }
    const escaped = q.replace(/[\\*?]/g, "\\$&");
    const result = await request(c, "/_search", "POST", {
      size: keyed.size, _source: false, track_total_hits: false,
      query: { bool: {
        filter: [{ ids: { values: [...keyed.keys()] } }],
        should: [
          { wildcard: { "text.raw": { value: escaped, case_insensitive: true, boost: 12 } } },
          { wildcard: { "text.raw": { value: escaped + "*", case_insensitive: true, boost: 7 } } },
          { match_phrase: { text: { query: q, boost: 5 } } },
          { wildcard: { "text.raw": { value: "*" + escaped + "*", case_insensitive: true, boost: 3 } } },
          { match: { text: { query: q, fuzziness: "AUTO", operator: "and" } } },
        ], minimum_should_match: 1,
      } },
    });
    if (result.timed_out || result._shards?.failed || !Array.isArray(result.hits?.hits)) throw new Error("Incomplete Elasticsearch results");
    const matched = new Set<T>();
    const ranked: T[] = [];
    for (const hit of result.hits.hits) {
      const row = keyed.get(hit._id)?.row;
      if (row !== undefined && !matched.has(row)) { matched.add(row); ranked.push(row); }
    }
    // Preserve literal matches even if an indexing/analysis quirk misses them.
    for (const row of fallback()) if (!matched.has(row)) { matched.add(row); ranked.push(row); }
    if (now - lastCleanup > 60 * 60_000) {
      lastCleanup = now;
      // Do not retain outdated snapshots indefinitely. This is best effort and
      // does not affect search availability if the maintenance privilege is absent.
      void request(c, "/_delete_by_query?conflicts=proceed&wait_for_completion=false", "POST",
        { query: { range: { seenAt: { lt: "now-1d" } } } }).catch(() => {});
    }
    return ranked;
  } catch {
    ready.clear();
    indexed.clear();
    backoffUntil = Date.now() + 30_000;
    if (process.env.NODE_ENV !== "test") console.warn("[search] Elasticsearch unavailable; using existing search for 30 seconds");
    return fallback();
  }
}

export async function rankPluginHits<T extends { project_id: string; title?: string; slug?: string; description?: string; author?: string }>(hits: T[], q: string, preserveAll = true) {
  return searchRows("plugins", hits, q, hit => hit.project_id, hit => [hit.title, hit.slug, hit.description, hit.author], preserveAll);
}
