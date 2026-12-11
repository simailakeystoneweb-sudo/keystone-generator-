import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ClaudeService, PreviewFacts } from "../ai/claude.js";
import type { PlacesClient } from "../campaigns/places.js";
import { INDUSTRIES, isIndustryKey } from "../campaigns/industries.js";
import type { Config } from "../config.js";
import type { CRM } from "../crm/db.js";
import { fetchPage } from "../leads/audit.js";
import type { Fetch } from "../leads/finder.js";
import type { Lead } from "../types.js";
import { slugify } from "../campaigns/runner.js";
import { extractBrand } from "./brand.js";
import { NetlifyClient, previewHeadersFile } from "./netlify.js";
import { localBusinessSchema, PREVIEW_CSP, sanitizePreviewHtml } from "./sanitize.js";
import type { Screenshotter } from "./screenshots.js";

export interface PreviewDeps {
  crm: CRM;
  cfg: Config;
  claude: ClaudeService | null;
  places: PlacesClient | null;
  netlify: NetlifyClient | null;
  screenshots: Screenshotter | null;
  fetchImpl?: Fetch;
  now?: () => Date;
  /** Screenshot the live Netlify URL after deploying (default true). */
  screenshotLive?: boolean;
}

const MAX_IMAGE_BYTES = 4_000_000;

/** Only real JPEG/PNG/WebP bytes are saved (never whatever a server sends). */
function imageExt(bytes: Buffer): "jpg" | "png" | "webp" | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (bytes.length > 12 && bytes.subarray(0, 4).toString("latin1") === "RIFF" && bytes.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  return null;
}

/** What customers of this trade usually do first. */
export function primaryActionFor(category: string | null): string {
  switch (category) {
    case "roofing":
    case "general_contractor":
    case "landscaping":
      return "Get a free quote (call)";
    case "auto_detailing":
      return "Book a detail (call)";
    default:
      return "Call now";
  }
}

export class PreviewService {
  private fetchImpl: Fetch;
  private now: () => Date;

  constructor(private deps: PreviewDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
    this.now = deps.now ?? (() => new Date());
  }

  siteDir(slug: string): string {
    return path.join(this.deps.cfg.dataDir, "sites", slug);
  }

  private mustLead(id: number): Lead & { slug: string } {
    const { crm } = this.deps;
    let lead = crm.getLead(id);
    if (!lead) throw new Error(`lead ${id} not found`);
    if (lead.noSolicitation) throw new Error("This business's website says no solicitation — no preview is built for it.");
    if (!lead.slug) lead = crm.updateLead(id, { slug: crm.uniqueSlug(slugify(lead.businessName), id) });
    return lead as Lead & { slug: string };
  }

  private async downloadImage(url: string): Promise<Buffer | null> {
    try {
      const res = await this.fetchImpl(url, { signal: AbortSignal.timeout(15_000), headers: { Accept: "image/*" } });
      if (!res.ok) return null;
      const bytes = Buffer.from(await res.arrayBuffer());
      return bytes.length <= MAX_IMAGE_BYTES && imageExt(bytes) ? bytes : null;
    } catch {
      return null;
    }
  }

  /**
   * Build sites/<slug>/index.html for a lead from verified facts, screenshot it,
   * and record it on the lead. Does not deploy or send anything.
   */
  async build(leadId: number): Promise<{ dir: string; html: string; lead: Lead }> {
    const { crm, cfg, claude } = this.deps;
    if (!claude) throw new Error("Claude is not configured: set ANTHROPIC_API_KEY.");
    const lead = this.mustLead(leadId);
    const dir = this.siteDir(lead.slug);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });

    // Their current site: colours, logo, photos and their own wording.
    const page = lead.website ? await fetchPage(lead.website, this.fetchImpl) : null;
    const brand = page && page.status < 400 ? extractBrand(page.html, page.finalUrl || lead.website!) : { colors: [], logoUrl: null, imageUrls: [], text: "" };

    const images: PreviewFacts["images"] = [];
    const save = (name: string, bytes: Buffer, role: "logo" | "photo", source: string) => {
      const file = `${name}.${imageExt(bytes)}`;
      writeFileSync(path.join(dir, file), bytes);
      images.push({ file, role, source });
    };
    if (brand.logoUrl) {
      const b = await this.downloadImage(brand.logoUrl);
      if (b) save("logo", b, "logo", "their current website");
    }
    let n = 0;
    for (const url of brand.imageUrls.slice(0, 3)) {
      const b = await this.downloadImage(url);
      if (b && b.length > 15_000) save(`photo-${++n}`, b, "photo", "their current website");
    }
    // Google listing photos (paid per photo; credited as Google requires).
    const credits: string[] = [];
    if (this.deps.places && lead.photos?.length) {
      for (const p of lead.photos.slice(0, cfg.previewMaxPlacePhotos)) {
        try {
          const { bytes } = await this.deps.places.photo(p.name, 1600, { leadId });
          if (imageExt(bytes)) {
            save(`photo-${++n}`, bytes, "photo", "their Google listing");
            const who = p.attributions.map((a) => a.displayName).filter(Boolean).join(", ");
            if (who) credits.push(who);
          }
        } catch {
          /* skip a photo that won't download */
        }
      }
    }

    const facts: PreviewFacts = {
      businessName: lead.businessName,
      tradeLabel: lead.category && isIndustryKey(lead.category) ? INDUSTRIES[lead.category].label : (lead.industry ?? "Local service"),
      city: lead.city,
      address: lead.address,
      phone: lead.phone,
      email: lead.email,
      currentWebsite: lead.website,
      googleMapsUrl: lead.googleMapsUrl,
      hours: lead.hours ?? [],
      googleRating: lead.rating,
      googleReviewCount: lead.reviewCount,
      reviews: (lead.reviews ?? []).filter((r) => r.text && (r.rating ?? 5) >= 4).slice(0, 5).map((r) => ({ firstName: r.firstName, rating: r.rating, text: r.text.slice(0, 600) })),
      googleDescription: lead.description,
      ownWebsiteText: brand.text,
      brandColors: brand.colors,
      images,
      primaryAction: primaryActionFor(lead.category),
    };

    const { html: raw } = await claude.generateWebsitePreview(facts);
    let html = sanitizePreviewHtml(raw, {
      businessName: lead.businessName,
      agencyName: cfg.sender.company,
      agencyUrl: cfg.sender.website,
      designerName: cfg.sender.name,
      allowedImages: images.map((i) => i.file),
      currentWebsite: lead.website,
      structuredData: localBusinessSchema({ name: lead.businessName, address: lead.address, phone: lead.phone, email: lead.email, website: lead.website, mapsUrl: lead.googleMapsUrl, city: lead.city }),
    });
    if (credits.length) {
      const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
      html = html.replace('<div class="ks-preview-credit">', `<div class="ks-preview-credit">Photos from Google: ${esc([...new Set(credits)].join(", "))}.<br>`);
    }
    writeFileSync(path.join(dir, "index.html"), html);
    writeFileSync(path.join(dir, "_headers"), previewHeadersFile(PREVIEW_CSP));

    const shots = { ...(lead.shots ?? {}) };
    if (this.deps.screenshots) {
      try {
        const s = await this.deps.screenshots.capture(pathToFileURL(path.join(dir, "index.html")).href, `${lead.slug}-preview`, { fullPage: true });
        shots.previewDesktop = s.desktop;
        shots.previewMobile = s.mobile;
      } catch (err) {
        crm.logEvent(leadId, "preview.screenshot_failed", err instanceof Error ? err.message : String(err));
      }
    }
    crm.updateLead(leadId, { previewPath: dir, previewStatus: "GENERATED", previewUpdatedAt: this.now().toISOString(), shots });
    crm.logEvent(leadId, "preview.generated", `${images.length} images, ${Math.round(html.length / 1024)} KB`);
    return { dir, html, lead: crm.getLead(leadId)! };
  }

  /** Deploy the built preview as its own Netlify site (<slug>-preview), confirm it loads, screenshot it. */
  async deploy(leadId: number): Promise<{ url: string; lead: Lead }> {
    const { crm, netlify } = this.deps;
    if (!netlify) throw new Error("Netlify is not configured: set NETLIFY_AUTH_TOKEN.");
    const lead = this.mustLead(leadId);
    if (!lead.previewPath) throw new Error("Build the preview first.");
    const files = readdirSync(lead.previewPath).map((f) => ({ path: f, body: readFileSync(path.join(lead.previewPath!, f)) }));
    if (!files.some((f) => f.path === "index.html")) throw new Error("The preview folder has no index.html; rebuild it.");

    let siteId = lead.previewSiteId;
    let siteName = lead.previewSiteName;
    if (!siteId) {
      const site = await netlify.createSite(`${lead.slug}-preview`);
      siteId = site.id;
      siteName = site.name;
      crm.updateLead(leadId, { previewSiteId: siteId, previewSiteName: siteName });
    }
    try {
      const d = await netlify.deploy(siteId, files);
      const url = d.url || `https://${siteName}.netlify.app`;
      // Open the link to confirm it really loads and isn't indexable.
      const check = await fetchPage(url, this.fetchImpl, 20_000);
      if (!check || check.status >= 400) throw new Error(`Deployed, but ${url} didn't load (HTTP ${check?.status ?? "no response"}).`);
      if (!/<meta name="robots" content="noindex, nofollow">/.test(check.html)) throw new Error(`Deployed, but ${url} is missing the noindex tag.`);
      const shots = { ...(lead.shots ?? {}) };
      if (this.deps.screenshots && this.deps.screenshotLive !== false) {
        try {
          const s = await this.deps.screenshots.capture(url, `${lead.slug}-live`);
          shots.liveDesktop = s.desktop;
          shots.liveMobile = s.mobile;
        } catch (err) {
          crm.logEvent(leadId, "preview.screenshot_failed", err instanceof Error ? err.message : String(err));
        }
      }
      crm.updateLead(leadId, { previewUrl: url, previewStatus: "DEPLOYED", previewUpdatedAt: this.now().toISOString(), shots });
      crm.logEvent(leadId, "preview.deployed", url);
      return { url, lead: crm.getLead(leadId)! };
    } catch (err) {
      crm.updateLead(leadId, { previewStatus: "FAILED" });
      crm.logEvent(leadId, "preview.deploy_failed", err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  /** Screenshot the business's current website (desktop + phone) and fold real-browser findings into its audit. */
  async screenshotOldSite(lead: Lead): Promise<void> {
    if (!this.deps.screenshots || !lead.website || !lead.slug) return;
    const url = /^https?:/i.test(lead.website) ? lead.website : `https://${lead.website}`;
    const s = await this.deps.screenshots.capture(url, `${lead.slug}-old`);
    const { crm } = this.deps;
    const fresh = crm.getLead(lead.id)!;
    const audit = fresh.audit;
    if (audit) {
      const add = (code: string, detail: string) => {
        if (!audit.findings.some((f) => f.code === code)) audit.findings.push({ kind: "problem", code, detail });
      };
      if (s.horizontalOverflow) add("scrolls_sideways", "On a phone the page is wider than the screen and scrolls sideways.");
      if (s.firstPaintMs != null && s.firstPaintMs > 4000) add("slow_first_paint", `Nothing shows for ${(s.firstPaintMs / 1000).toFixed(1)}s on a phone.`);
      if (s.brokenImages > 0) add("broken_images", `${s.brokenImages} broken image${s.brokenImages > 1 ? "s" : ""} on the homepage.`);
    }
    crm.updateLead(lead.id, { shots: { ...(fresh.shots ?? {}), oldDesktop: s.desktop, oldMobile: s.mobile }, ...(audit ? { audit } : {}) });
  }
}
