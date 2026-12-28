"use client";
import { useEffect, useState } from "react";
import { api } from "./api";

/** Debounced server search; never allow an older response to replace newer input. */
export function useSearchIds(path: string, query: string, revision = "") {
  const q = query.trim();
  const key = path + "\n" + q + "\n" + revision;
  const [result, setResult] = useState<{key: string; ids: string[]} | null>(null);
  useEffect(() => {
    if (!q) return;
    let active = true;
    const timer = setTimeout(() => {
      const separator = path.includes("?") ? "&" : "?";
      void api.get<{ids: string[]}>(path + separator + "q=" + encodeURIComponent(q))
        .then(value => { if (active && Array.isArray(value.ids)) setResult({ key, ids: value.ids }); })
        .catch(() => { if (active) setResult(null); });
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [key, path, q]);
  return q && result?.key === key ? result.ids : null;
}

export function applySearchIds<T>(rows: readonly T[], ids: readonly string[] | null, identify: (row: T) => string, fallback: (row: T) => boolean): T[] {
  if (!ids) return rows.filter(fallback);
  const map = new Map(rows.map(row => [identify(row), row]));
  return [...new Set(ids)].flatMap(id => { const row = map.get(id); return row === undefined ? [] : [row]; });
}
