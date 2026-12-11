import type { Config } from "../config.js";
import { emptyStats, type CRM } from "../crm/db.js";
import { auditWebsite } from "../leads/audit.js";
import { findContact } from "../leads/enrich.js";
import type { Fetch } from "../leads/finder.js";
import type { Campaign, CampaignStats, Lead } from "../types.js";
import { ChainDetector, knownFranchise, looksLikeFranchiseLocationPage } from "./franchise.js";
import { INDUSTRIES, isIndustryKey, type IndustryKey } from "./industries.js";
import { distanceMiles, type LatLng, type PlaceSummary, type PlacesClient } from "./places.js";
import { recommendPrice, scoreLead, websiteOpportunityPoints } from "./scoring.js";

export interface RunnerDeps {
  crm: CRM;
  cfg: Config;
  places: PlacesClient;
  fetchImpl?: Fetch;
  now?: () => Date;
  /** Optional: screenshot the business's current site (desktop + mobile). Failures are ignored. */
  screenshotSite?: (lead: Lead) => Promise<void>;
  /** Called whenever leads change, e.g. to rewrite leads.csv. */
  onLeadsChanged?: () => void;
}

const MILES_TO_M = 1609.344;

export function slugify(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/['’]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .replace(/-+$/, "") || "business"
  );
}

/** Search plan: the centre city first, then each nearby area; every industry in each area. */
export function planQueries(c: Pick<Campaign, "centerLabel" | "areas" | "industries">): { industry: IndustryKey; area: string; text: string }[] {
  const areas = [c.centerLabel, ...c.areas.filter((a) => a.trim() && a.trim().toLowerCase() !== c.centerLabel.toLowerCase())];
  const out: { industry: IndustryKey; area: string; text: string }[] = [];
  for (const area of areas) {
    for (const ind of c.industries.filter(isIndustryKey)) {
      const place = /,\s*[A-Z]{2}\b/.test(area) ? area : `${area}, CA`;
      out.push({ industry: ind, area, text: `${INDUSTRIES[ind].query} in ${place}` });
    }
  }
  return out;
}

/**
 * Runs a lead campaign: search → filter (radius, closed, franchise/chain, duplicates)
 * → audit website + find contact info → (only if it can still qualify) reviews/hours/photos
 * → 100-point score → qualified / below threshold / excluded.
 *
 * Stops at the target number of qualified leads, the search-request cap, the cost cap,
 * or when aborted. Every lead it touches is stored, so no business is ever evaluated
 * (or paid for) twice across campaigns.
 */
export class CampaignRunner {
  private now: () => Date;

  constructor(private deps: RunnerDeps) {
    this.now = deps.now ?? (() => new Date());
  }

  async run(campaignId: number, signal?: AbortSignal): Promise<Campaign> {
    const { crm } = this.deps;
    let campaign = crm.getCampaign(campaignId);
    if (!campaign) throw new Error(`campaign ${campaignId} not found`);
    const stats: CampaignStats = { ...emptyStats(), ...campaign.stats, excluded: { ...campaign.stats.excluded }, log: [...campaign.stats.log] };
    const log = (m: string) => {
      stats.log.push(`${this.now().toISOString().slice(11, 19)} ${m}`);
      if (stats.log.length > 200) stats.log.splice(0, stats.log.length - 200);
    };
    const save = (patch: Partial<Pick<Campaign, "status" | "error">> = {}) => {
      stats.costUsd = crm.usageSummary({ campaignId }).totalUsd;
      campaign = crm.updateCampaign(campaignId, { ...patch, stats });
    };
    const exclude = (reason: string) => {
      stats.excluded[reason] = (stats.excluded[reason] ?? 0) + 1;
    };

    save({ status: "RUNNING", error: null });
    try {
      let center: LatLng;
      if (campaign.centerLat != null && campaign.centerLng != null) center = { lat: campaign.centerLat, lng: campaign.centerLng };
      else {
        const g = await this.deps.places.geocode(campaign.centerLabel, { campaignId });
        center = { lat: g.lat, lng: g.lng };
        crm.updateCampaign(campaignId, { centerLat: g.lat, centerLng: g.lng });
        log(`centre: ${g.address} (${g.lat.toFixed(4)}, ${g.lng.toFixed(4)})`);
      }

      const chains = new ChainDetector();
      const seen = new Set<string>();
      const queries = planQueries(campaign);
      log(`${queries.length} searches planned; target ${campaign.targetCount} qualified leads`);

      for (const q of queries) {
        if (signal?.aborted) break;
        if (stats.qualified >= campaign.targetCount) break;
        if (stats.searches >= campaign.maxSearchRequests) {
          log(`stopped: search limit (${campaign.maxSearchRequests}) reached`);
          break;
        }
        if (stats.costUsd >= campaign.maxCostUsd) {
          log(`stopped: cost limit ($${campaign.maxCostUsd.toFixed(2)}) reached`);
          break;
        }

        const page = await this.deps.places.searchText(q.text, center, campaign.radiusMiles * MILES_TO_M, { campaignId });
        stats.searches++;
        for (const p of page.places) chains.observe(p.name, p.website);
        log(`"${q.text}": ${page.places.length} results`);

        for (const p of page.places) {
          if (signal?.aborted || stats.qualified >= campaign.targetCount) break;
          if (seen.has(p.id)) continue;
          seen.add(p.id);
          stats.found++;
          await this.evaluate(campaign, q.industry, p, center, chains, stats, exclude, log);
          save();
        }
        this.deps.onLeadsChanged?.();
      }

      const status = signal?.aborted ? "STOPPED" : "DONE";
      log(`${status === "DONE" ? "finished" : "stopped"}: ${stats.qualified} qualified, ${stats.belowThreshold} below ${campaign.qualifyScore}, ${Object.values(stats.excluded).reduce((a, b) => a + b, 0)} excluded, ${stats.duplicates} already known`);
      save({ status });
      this.deps.onLeadsChanged?.();
      return campaign;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log(`failed: ${message}`);
      save({ status: "FAILED", error: message });
      this.deps.onLeadsChanged?.();
      throw err;
    }
  }

  private async evaluate(
    campaign: Campaign,
    industry: IndustryKey,
    p: PlaceSummary,
    center: LatLng,
    chains: ChainDetector,
    stats: CampaignStats,
    exclude: (reason: string) => void,
    log: (m: string) => void,
  ): Promise<void> {
    const { crm, cfg } = this.deps;
    const fetchImpl = this.deps.fetchImpl ?? fetch;

    // Duplicate across campaigns: never re-target (or re-pay for) a business we already have.
    const existing = crm.findExisting({ source: "google_places", sourceId: p.id, website: p.website, phone: p.phone });
    if (existing) {
      stats.duplicates++;
      return;
    }

    const dist = p.location ? distanceMiles(center, p.location) : null;
    const reject = (reason: string) => {
      exclude(reason);
      const lead = this.store(campaign, industry, p, dist);
      crm.updateLead(lead.id, { qualification: "EXCLUDED", exclusionReason: reason });
      crm.setStatus(lead.id, "skipped", reason);
    };

    if (p.businessStatus && p.businessStatus !== "OPERATIONAL") return reject(p.businessStatus === "CLOSED_PERMANENTLY" ? "permanently closed" : "temporarily closed");
    if (dist !== null && dist > campaign.radiusMiles) return reject("outside radius");
    const franchise = knownFranchise(p.name);
    if (franchise) return reject(`franchise (${franchise})`);
    if (chains.isChain(p.name, p.website) || looksLikeFranchiseLocationPage(p.website)) return reject("chain / multi-location brand");

    const lead = this.store(campaign, industry, p, dist);

    // Website audit + contact details from the business's own site.
    const { audit, page } = await auditWebsite(p.website, fetchImpl);
    const contact = await findContact(p.website, page, { hunterApiKey: cfg.hunterApiKey, fetchImpl }).catch(() => null);
    crm.updateLead(lead.id, {
      audit,
      email: contact?.email ?? undefined,
      contactName: contact?.contactName ?? undefined,
      contactFormUrl: contact?.contactFormUrl ?? null,
      contactFormCaptcha: contact?.captcha ?? false,
      noSolicitation: contact?.noSolicitation ?? false,
    });
    let audited = audit;
    if (this.deps.screenshotSite && p.website) {
      // A real browser adds what a plain fetch can't see (sideways scrolling, slow first paint, broken images).
      await this.deps.screenshotSite(crm.getLead(lead.id)!).catch(() => undefined);
      audited = crm.getLead(lead.id)!.audit ?? audit;
    }

    if (contact?.noSolicitation) {
      exclude("site says no solicitation");
      crm.updateLead(lead.id, { qualification: "EXCLUDED", exclusionReason: "site says no solicitation" });
      crm.setStatus(lead.id, "skipped", "website says no solicitation (rule 3)");
      return;
    }
    const web = websiteOpportunityPoints(p.website, audited);
    if (p.website && audit.reachable && web.points <= cfg.campaigns.strongSiteMaxPoints) {
      exclude("already has a strong website");
      crm.updateLead(lead.id, { qualification: "EXCLUDED", exclusionReason: `strong website (${web.points}/30 improvement points)` });
      crm.setStatus(lead.id, "skipped", "already has a strong website");
      return;
    }

    const base = {
      industry,
      website: p.website,
      audit: audited,
      rating: p.rating,
      reviewCount: p.reviewCount,
      phone: p.phone,
      email: contact?.email ?? null,
      contactFormUrl: contact?.contactFormUrl ?? null,
      ownerName: contact?.contactName ?? null,
      now: this.now(),
    };
    // Reviews/hours/photos cost a Place Details call: only fetch them if the lead can still qualify
    // (recent reviews are worth at most 6 more points than "unknown").
    const prelim = scoreLead({ ...base, latestReviewAt: null });
    let latestReviewAt: Date | null = null;
    if (prelim.total + 6 >= campaign.qualifyScore) {
      const d = await this.deps.places.details(p.id, { campaignId: campaign.id, leadId: lead.id });
      const times = d.reviews.map((r) => (r.publishTime ? new Date(r.publishTime) : null)).filter((x): x is Date => Boolean(x) && !Number.isNaN(x!.getTime()));
      latestReviewAt = times.length ? new Date(Math.max(...times.map((t) => t.getTime()))) : null;
      crm.updateLead(lead.id, {
        hours: d.hours.length ? d.hours : null,
        reviews: d.reviews.filter((r) => r.text).map((r) => ({ firstName: r.firstName, rating: r.rating, text: r.text, publishTime: r.publishTime })),
        photos: d.photos.slice(0, 10),
        description: d.editorialSummary ?? undefined,
      });
    }

    const score = scoreLead({ ...base, latestReviewAt });
    const qualified = score.total >= campaign.qualifyScore;
    const price = recommendPrice({ industry, reviewCount: p.reviewCount, hasWebsite: Boolean(p.website) });
    const noAutomatableChannel = !contact?.email && (!contact?.contactFormUrl || contact.captcha);
    crm.updateLead(lead.id, {
      leadScore: score.total,
      score: score.total,
      scoreBreakdown: score,
      qualification: qualified ? "QUALIFIED" : "BELOW_THRESHOLD",
      price,
      sendByHand: noAutomatableChannel,
    });
    if (qualified) {
      stats.qualified++;
      log(`qualified: ${p.name} (${score.total}/100)`);
    } else {
      stats.belowThreshold++;
    }
  }

  /** Create the lead record (with a unique slug) and link it to the campaign. */
  private store(campaign: Campaign, industry: IndustryKey, p: PlaceSummary, dist: number | null): Lead {
    const { crm } = this.deps;
    const city = /,\s*([^,]+),\s*[A-Z]{2}\s+\d{5}/.exec(p.address ?? "")?.[1]?.trim() ?? null;
    const { lead } = crm.upsertBusiness({
      businessName: p.name,
      phone: p.phone,
      website: p.website,
      industry: INDUSTRIES[industry].label,
      city,
      address: p.address,
      source: "google_places",
      sourceId: p.id,
      rating: p.rating,
      reviewCount: p.reviewCount,
    });
    crm.updateLead(lead.id, {
      category: industry,
      googleMapsUrl: p.mapsUrl,
      lat: p.location?.lat ?? null,
      lng: p.location?.lng ?? null,
      distanceMiles: dist == null ? null : Math.round(dist * 10) / 10,
      slug: crm.uniqueSlug(slugify(p.name), lead.id),
    });
    crm.linkLeadToCampaign(campaign.id, lead.id);
    return crm.getLead(lead.id)!;
  }
}
