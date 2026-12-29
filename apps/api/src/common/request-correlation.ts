import { recordHttpMetric } from "./http-metrics";
import { randomUUID } from "node:crypto";
import type { Request, Response, NextFunction } from "express";

/**
 * Attach a bounded correlation ID to every HTTP response and emit one
 * structured completion record. Never log query strings, bodies, cookies,
 * bearer tokens or client IP addresses.
 */
export function requestCorrelation() {
  return (req: Request, res: Response, next: NextFunction) => {
    const supplied = req.headers["x-request-id"];
    const requestId = typeof supplied === "string" && /^[A-Za-z0-9._-]{16,128}$/.test(supplied)
      ? supplied
      : randomUUID();
    const startedAt = process.hrtime.bigint();

    res.setHeader("X-Request-ID", requestId);
    res.once("finish", () => {
      const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
      const statusCode = res.statusCode;
      recordHttpMetric(statusCode,durationMs);
      const level = statusCode >= 500 ? "error" : statusCode >= 400 ? "warn" : "info";
      const record = {
        timestamp: new Date().toISOString(),
        level,
        event: "http.request",
        requestId,
        method: req.method,
        route: typeof req.route?.path === "string" ? req.route.path : "unmatched",
        statusCode,
        durationMs: Math.round(durationMs * 100) / 100,
      };
      console.log(JSON.stringify(record));
    });
    next();
  };
}
