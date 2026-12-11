/**
 * Netlify deploys via the REST API's file-digest method (shapes checked against
 * Netlify's official OpenAPI spec, @netlify/open-api 3.1.0):
 *   POST /sites                         { name }               → site { id, name, ssl_url, admin_url }
 *   POST /sites/{site_id}/deploys       { files: {path: sha1} } → deploy { id, required: [sha1], state }
 *   PUT  /deploys/{deploy_id}/files/{path}  (application/octet-stream)
 *   GET  /deploys/{deploy_id}           → poll state until "ready"
 * The personal access token stays on the server (NETLIFY_AUTH_TOKEN).
 */
import { createHash } from "node:crypto";
import type { Fetch } from "../leads/finder.js";

const API = "https://api.netlify.com/api/v1";

export class NetlifyError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "NetlifyError";
  }
}

export interface DeployResult {
  siteId: string;
  siteName: string;
  url: string;
  adminUrl: string | null;
  deployId: string;
}

export interface NetlifyFile {
  /** Path inside the site, e.g. "index.html" or "photo-1.jpg". */
  path: string;
  body: Buffer;
}

export class NetlifyClient {
  private fetchImpl: Fetch;
  private sleep: (ms: number) => Promise<void>;

  constructor(private opts: { token: string; fetchImpl?: Fetch; sleep?: (ms: number) => Promise<void>; onRequest?: (operation: string) => void }) {
    if (!opts.token) throw new NetlifyError("NETLIFY_AUTH_TOKEN is not set", 0);
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async req<T>(method: string, path: string, body?: unknown, contentType = "application/json"): Promise<T> {
    const res = await this.fetchImpl(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.opts.token}`, ...(body !== undefined ? { "Content-Type": contentType } : {}) },
      body: body === undefined ? undefined : contentType === "application/json" ? JSON.stringify(body) : (body as BodyInit),
      signal: AbortSignal.timeout(60_000),
    });
    this.opts.onRequest?.(`${method} ${path.replace(/\/[0-9a-f-]{8,}/gi, "/:id").replace(/\/files\/.*/, "/files/:path")}`);
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 300);
      try {
        const j = JSON.parse(text) as { message?: string; errors?: unknown };
        msg = j.message ?? (j.errors ? JSON.stringify(j.errors).slice(0, 300) : msg);
      } catch {
        /* not JSON */
      }
      throw new NetlifyError(`Netlify ${res.status}: ${msg}`, res.status);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  /** Create a site named `name` (falls back to name-xxxx if it's taken). */
  async createSite(name: string): Promise<{ id: string; name: string; url: string; adminUrl: string | null }> {
    type Site = { id: string; name: string; ssl_url?: string; url?: string; admin_url?: string };
    for (let attempt = 0; attempt < 4; attempt++) {
      const candidate = attempt === 0 ? name : `${name}-${createHash("sha1").update(`${name}:${attempt}:${Date.now()}`).digest("hex").slice(0, 4)}`;
      try {
        const s = await this.req<Site>("POST", "/sites", { name: candidate });
        return { id: s.id, name: s.name, url: s.ssl_url ?? s.url ?? `https://${s.name}.netlify.app`, adminUrl: s.admin_url ?? null };
      } catch (err) {
        // 422: the subdomain is already taken by someone else — try a suffixed name.
        if (!(err instanceof NetlifyError) || err.status !== 422) throw err;
      }
    }
    throw new NetlifyError(`Couldn't find a free Netlify site name for "${name}"`, 422);
  }

  /** Deploy `files` to an existing site (digest method: only changed files are uploaded). */
  async deploy(siteId: string, files: NetlifyFile[], opts: { timeoutMs?: number } = {}): Promise<{ deployId: string; url: string }> {
    const sha = new Map<string, NetlifyFile>();
    const digests: Record<string, string> = {};
    for (const f of files) {
      const clean = f.path.replace(/^\/+/, "");
      if (!clean || clean.includes("..")) throw new NetlifyError(`bad file path ${f.path}`, 0);
      const d = createHash("sha1").update(f.body).digest("hex");
      digests[`/${clean}`] = d;
      sha.set(d, { path: clean, body: f.body });
    }
    type Deploy = { id: string; state?: string; required?: string[]; ssl_url?: string; deploy_ssl_url?: string; url?: string; error_message?: string };
    const created = await this.req<Deploy>("POST", `/sites/${encodeURIComponent(siteId)}/deploys`, { files: digests });
    for (const digest of created.required ?? []) {
      const f = sha.get(digest);
      if (!f) continue;
      const encoded = f.path.split("/").map(encodeURIComponent).join("/");
      await this.req("PUT", `/deploys/${encodeURIComponent(created.id)}/files/${encoded}`, f.body, "application/octet-stream");
    }
    const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
    let d: Deploy = created;
    while (d.state !== "ready") {
      if (d.state === "error") throw new NetlifyError(`Netlify deploy failed: ${d.error_message ?? "unknown error"}`, 500);
      if (Date.now() > deadline) throw new NetlifyError(`Netlify deploy ${created.id} not ready in time (state: ${d.state})`, 504);
      await this.sleep(1500);
      d = await this.req<Deploy>("GET", `/deploys/${encodeURIComponent(created.id)}`);
    }
    return { deployId: created.id, url: d.ssl_url ?? d.url ?? d.deploy_ssl_url ?? "" };
  }
}

/** Netlify `_headers`: never indexed, strict CSP, no framing by other sites. */
export function previewHeadersFile(csp: string): string {
  return ["/*", "  X-Robots-Tag: noindex, nofollow", `  Content-Security-Policy: ${csp}`, "  X-Content-Type-Options: nosniff", "  Referrer-Policy: no-referrer", ""].join("\n");
}
