import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { Config } from "../config.js";

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Bearer DASHBOARD_TOKEN on every /api route. With no token set the API is open (local use only). */
export function requireToken(cfg: Config) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!cfg.dashboardToken) return next();
    const header = req.header("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    if (header && safeEqual(header, cfg.dashboardToken)) return next();
    res.status(401).json({ error: "unauthorized" });
  };
}

/**
 * With no DASHBOARD_TOKEN the API has no auth, so only allow sensitive calls (AI, sending) from this
 * machine. Uses the socket address, which can't be spoofed with X-Forwarded-For.
 */
export function localOnlyWithoutToken(cfg: Config) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (cfg.dashboardToken) return next();
    const ip = req.socket.remoteAddress ?? "";
    if (ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1") return next();
    res.status(403).json({ error: "Set DASHBOARD_TOKEN to use this endpoint from another machine." });
  };
}

/** Fixed-window per-client limit so a leaked token or a stuck button can't run up the Claude bill or spam leads. */
export function rateLimit(perMinute: number, what = "requests") {
  const hits = new Map<string, { windowStart: number; count: number }>();
  return (req: Request, res: Response, next: NextFunction) => {
    if (perMinute <= 0) return next();
    const key = req.ip ?? req.socket.remoteAddress ?? "unknown";
    const now = Date.now();
    const h = hits.get(key);
    if (!h || now - h.windowStart >= 60_000) {
      hits.set(key, { windowStart: now, count: 1 });
      if (hits.size > 10_000) hits.clear();
      return next();
    }
    if (++h.count > perMinute) {
      res.setHeader("Retry-After", String(Math.ceil((h.windowStart + 60_000 - now) / 1000)));
      return void res.status(429).json({ error: `Too many ${what}; slow down.` });
    }
    next();
  };
}

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function hostnameOf(hostHeader: string | undefined): string {
  if (!hostHeader) return "";
  if (hostHeader.startsWith("[")) return hostHeader.slice(0, hostHeader.indexOf("]") + 1).toLowerCase();
  return hostHeader.split(":")[0].toLowerCase();
}

/**
 * Cross-site request forgery / DNS-rebinding / LAN exposure guard for the whole /api.
 *
 * - Without DASHBOARD_TOKEN the API has no auth, so it only answers requests addressed to
 *   localhost from this machine. The Host check also blocks DNS rebinding and requests
 *   arriving through a tunnel (ngrok, cloudflared), which would otherwise look local.
 * - Every write must be JSON. A cross-site page can only send JSON after a CORS preflight,
 *   which this server never approves, so a malicious site can't approve drafts or
 *   trigger "Send due" through your browser.
 * - Browser requests that say they come from another site (Origin / Sec-Fetch-Site) are refused.
 */
export function apiGuard(cfg: Config) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!cfg.dashboardToken) {
      const ip = req.socket.remoteAddress ?? "";
      const localSocket = ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
      if (!localSocket || !LOCAL_HOSTNAMES.has(hostnameOf(req.headers.host))) {
        return void res.status(403).json({ error: "Set DASHBOARD_TOKEN to use the API from anywhere but http://localhost on this machine." });
      }
    }
    const site = req.header("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") return void res.status(403).json({ error: "cross-site request refused" });
    const origin = req.header("origin");
    if (origin) {
      let originHost = "";
      try {
        originHost = new URL(origin).host.toLowerCase();
      } catch {
        /* "null" or garbage */
      }
      if (originHost !== (req.headers.host ?? "").toLowerCase()) return void res.status(403).json({ error: "cross-origin request refused" });
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && !req.is("application/json")) {
      return void res.status(415).json({ error: "send JSON (Content-Type: application/json)" });
    }
    next();
  };
}
