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


// Local relevance ranking for small, already-authorized candidate sets.
// No network, persistent index, credentials, or additional dependencies.
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const tokenize = (s: string) => [...new Set([
  ...(fold(s).match(/[\p{L}\p{N}]+/gu) ?? []),
  ...(fold(s.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")).match(/[\p{L}\p{N}]+/gu) ?? []),
])].slice(0, 64);

type Work = { remaining: number };
/** Optimal-string-alignment distance with adjacent swaps and a bounded edit band. */
function near(a: string, b: string, work: Work): number {
  if (a === b) return 0;
  const max = a.length >= 7 ? 2 : 1;
  if (a.length < 4 || a.length > 32 || b.length > 34 || Math.abs(a.length - b.length) > max) return Infinity;
  // Charge the full worst-case band before allocating; never run unbounded fuzzy work.
  const cost = a.length * (2 * max + 1);
  if (work.remaining < cost) return Infinity;
  work.remaining -= cost;
  const inf = max + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, j) => Math.min(j, inf));
  let older = previous.slice();
  for (let i = 1; i <= a.length; i++) {
    const current = new Array<number>(b.length + 1).fill(inf);
    current[0] = Math.min(i, inf);
    const start = Math.max(1, i - max), end = Math.min(b.length, i + max);
    for (let j = start; j <= end; j++) {
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + Number(a[i - 1] !== b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        current[j] = Math.min(current[j], older[j - 2] + 1);
    }
    older = previous;
    previous = current;
  }
  return previous[b.length] <= max ? previous[b.length] : Infinity;
}

function localRank<T>(candidates: Candidate<T>[], q: string, preserveAll: boolean): T[] {
  const query = fold(q);
  if (!query) return preserveAll ? candidates.map(candidate => candidate.row) : [];
  // Punctuation-only, IDs, and complex expressions retain literal semantics.
  const terms = /^[\p{L}\p{N}\s_-]+$/u.test(q) && /\p{L}/u.test(q) ? tokenize(q) : [];
  const fuzzy = terms.length > 0 && terms.length <= 6 && query.length <= 80;
  const work: Work = { remaining: 2_000_000 };
  const ranked = candidates.map((candidate, index) => {
    const fields = candidate.fields.map(fold);
    let score = 0;
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i], bonus = Math.max(0, 12 - i * 3);
      if (field === query) score = Math.max(score, 120 + bonus);
      else if (field.startsWith(query)) score = Math.max(score, 90 + bonus);
      else if (field.includes(query)) score = Math.max(score, 65 + bonus);
    }
    // A direct phrase is always more relevant than a typo match.
    if (!score && fuzzy) {
      const words = candidate.fields.map(tokenize);
      let total = 0;
      let all = true;
      for (const term of terms) {
        let best = 0;
        // First scan for exact and prefix matches without spending the fuzzy budget.
        for (let i = 0; i < words.length; i++) {
          const bonus = Math.max(0, 6 - i * 2);
          for (const word of words[i]) {
            if (word === term) best = Math.max(best, 36 + bonus);
            else if (word.startsWith(term)) best = Math.max(best, 28 + bonus);
          }
        }
        if (!best && term.length >= 4 && /\p{L}/u.test(term) && work.remaining > 0) {
          for (let i = 0; i < words.length; i++) {
            const bonus = Math.max(0, 6 - i * 2);
            for (const word of words[i]) {
              const distance = near(term, word, work);
              if (Number.isFinite(distance)) best = Math.max(best, 16 - distance * 3 + bonus);
            }
          }
        }
        if (!best) { all = false; break; }
        total += best;
      }
      if (all) score = total / terms.length;
    }
    return { row: candidate.row, index, score };
  });
  return ranked.filter(v => preserveAll || v.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index).map(v => v.row);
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
  const literal = () => preserveAll ? [...rows] : candidates.filter(c => c.fields.some(v => v.toLowerCase().includes(lower))).map(c => c.row);
  const fallback = () => candidates.length <= SEARCH_LIMIT ? localRank(candidates, q, preserveAll) : literal();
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
    if (process.env.NODE_ENV !== "test") console.warn("[search] Elasticsearch unavailable; using local smart search for 30 seconds");
    return fallback();
  }
}

export async function rankPluginHits<T extends { project_id: string; title?: string; slug?: string; description?: string; author?: string }>(hits: T[], q: string, preserveAll = true) {
  return searchRows("plugins", hits, q, hit => hit.project_id, hit => [hit.title, hit.slug, hit.description, hit.author], preserveAll);
}
