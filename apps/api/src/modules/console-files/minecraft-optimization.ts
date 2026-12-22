// Conservative, monotonic limits: never increase a user's existing low settings.
export function optimizeProperties(content: string, ramMb: number) {
  const targets: Record<string, number> = ramMb < 2048
    ? { "view-distance": 5, "simulation-distance": 4 }
    : ramMb < 4096 ? { "view-distance": 7, "simulation-distance": 5 }
    : { "view-distance": 8, "simulation-distance": 6 };
  const changes: Record<string, number> = {};
  const seen = new Set<string>();
  const lines = content.split(/\r?\n/).map(line => {
    const match = /^\s*(view-distance|simulation-distance)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) return line;
    const [, key, value] = match;
    seen.add(key);
    const current = Number(value);
    if (Number.isInteger(current) && current >= 2 && current <= targets[key]) return line;
    changes[key] = targets[key];
    return key + "=" + targets[key];
  });
  for (const [key, value] of Object.entries(targets)) if (!seen.has(key)) {
    lines.push(key + "=" + value); changes[key] = value;
  }
  return { content: lines.join("\n").replace(/\n+$/, "") + "\n", changes };
}
