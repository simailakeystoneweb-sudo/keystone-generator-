import express, { type Request, type Response } from "express";
import path from "node:path";
import type { Config } from "../config.js";
import type { CRM } from "../crm/db.js";
import type { PreviewService } from "../previews/builder.js";
import { PREVIEW_CSP } from "../previews/sanitize.js";
import { localOnlyWithoutToken, rateLimit } from "./security.js";

/** /api routes for building and deploying previews (mounted under /api, behind apiGuard + token). */
export function createPreviewApiRouter(cfg: Config, crm: CRM, previews: PreviewService | null): express.Router {
  const r = express.Router();
  const ai = [localOnlyWithoutToken(cfg), rateLimit(cfg.aiRateLimitPerMinute, "AI requests")];
  const deployLimit = [localOnlyWithoutToken(cfg), rateLimit(cfg.sendRateLimitPerMinute, "deploy requests")];
  const leadId = (req: Request) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0 || !crm.getLead(id)) throw Object.assign(new Error("lead not found"), { status: 404 });
    return id;
  };
  const handle = (fn: (req: Request) => Promise<unknown>) => async (req: Request, res: Response) => {
    try {
      if (!previews) throw Object.assign(new Error("Previews are not configured"), { status: 503 });
      res.json(await fn(req));
    } catch (err) {
      const e = err as { status?: number; message?: string };
      if (!e.status || e.status >= 500) console.error("[preview]", err);
      res.status(e.status && e.status < 600 ? e.status : 400).json({ error: e.message ?? "preview failed" });
    }
  };

  r.post(
    "/leads/:id/preview",
    ai,
    handle(async (req) => {
      const { lead } = await previews!.build(leadId(req));
      return { previewPath: `/previews/${lead.slug}/`, status: lead.previewStatus, shots: lead.shots };
    }),
  );
  r.post(
    "/leads/:id/preview/deploy",
    deployLimit,
    handle(async (req) => {
      const { url, lead } = await previews!.deploy(leadId(req));
      return { url, siteName: lead.previewSiteName, status: lead.previewStatus, shots: lead.shots };
    }),
  );
  return r;
}

/** Static serving of built preview sites and screenshots (public info only; never indexed). */
export function mountPreviewStatic(app: express.Express, cfg: Config): void {
  const headers = (res: Response) => {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res.setHeader("Content-Security-Policy", PREVIEW_CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
  };
  app.use("/previews/:slug", (req, res, next) => {
    if (!/^[a-z0-9-]{1,80}$/.test(String(req.params.slug))) return void res.status(404).end();
    express.static(path.join(cfg.dataDir, "sites", String(req.params.slug)), { setHeaders: headers, dotfiles: "deny", index: "index.html" })(req, res, next);
  });
  app.use("/shots", express.static(path.join(cfg.dataDir, "shots"), { setHeaders: headers, dotfiles: "deny", extensions: ["png"] }));
}
