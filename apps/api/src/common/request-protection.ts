import type { Request, Response, NextFunction } from "express";

// Bounded, process-local HTTP flood protection before body parsing. The
// reverse proxy must overwrite forwarding headers; never trust client headers.
export function requestProtection(maxActive = 200, maxPerMinute = 6000) {
  let active = 0, requests = 0, windowStart = Date.now();
  const clients = new Map<string, number>();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (now - windowStart >= 60000) { requests = 0; clients.clear(); windowStart = now; }
    const ip = req.ip ?? req.socket.remoteAddress ?? "unknown";
    // Without a configured trusted proxy, loopback is shared by all clients.
    const loopback = /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(ip);
    const sharedProxy = loopback && (process.env.NIMBUS_TRUST_LOCAL_PROXY !== "true" || (req.path === "/api/v1/protection/status" && !req.headers["x-forwarded-for"]));
    const clientCount = clients.get(ip) ?? 0;
    if (active >= maxActive || requests >= maxPerMinute || (!sharedProxy && clientCount >= 600)) {
      res.setHeader("Retry-After", active >= maxActive ? "5" : "60");
      res.status(429).json({ message: "Panel is receiving too many requests. Retry shortly." });
      return;
    }
    requests++;
    if (!sharedProxy) clients.set(ip, clientCount + 1);
    active++;
    let released = false;
    const release = () => { if (!released) { released = true; active--; } };
    res.once("finish", release);
    res.once("close", release);
    next();
  };
}
