import type { WebsiteAudit } from "../types.js";
import { INDUSTRIES, type IndustryKey } from "./industries.js";

/**
 * The 100-point lead score:
 *   website improvement opportunity 30 · purchasing ability 20 · activity & reputation 20 ·
 *   contact information 15 · recurring maintenance potential 15.
 * Pure function of what we verified about the business, so it's explainable and re-runnable.
 */
export interface ScoreInput {
  industry: IndustryKey | null;
  website: string | null;
  audit: WebsiteAudit | null;
  rating: number | null;
  reviewCount: number | null;
  /** Most recent Google review, if known. */
  latestReviewAt: Date | null;
  phone: string | null;
  email: string | null;
  contactFormUrl: string | null;
  ownerName: string | null;
  now?: Date;
}

export interface ScoreBreakdown {
  total: number;
  websiteOpportunity: number; // /30
  purchasingAbility: number; // /20
  activityReputation: number; // /20
  contactAvailability: number; // /15
  recurringPotential: number; // /15
  reasons: string[];
}

/** Points per website problem the audit finds. Capped at 30. */
const PROBLEM_POINTS: Record<string, number> = {
  http_error: 8, not_mobile_friendly: 7, scrolls_sideways: 5, no_https: 5, slow_first_paint: 4, broken_images: 3, slow_load: 4, legacy_markup: 4, outdated_copyright: 3, heavy_page: 2,
  images_missing_alt: 1, missing_title: 1, weak_title: 1, missing_meta_description: 1, missing_h1: 1,
  no_click_to_call: 2, no_contact_form: 2, site_builder: 2, no_online_booking: 1, no_analytics: 1, no_schema: 1, no_social_proof: 1,
  no_social_links: 0,
};

const cap = (n: number, max: number) => Math.max(0, Math.min(max, Math.round(n)));

export function websiteOpportunityPoints(website: string | null, audit: WebsiteAudit | null): { points: number; reason: string } {
  if (!website) return { points: 30, reason: "no website" };
  if (!audit) return { points: 15, reason: "website not audited" };
  if (audit.findings.some((f) => f.code === "site_down")) return { points: 27, reason: "website is down" };
  const pts = audit.findings.reduce((sum, f) => sum + (PROBLEM_POINTS[f.code] ?? 1), 0);
  const top = audit.findings.filter((f) => f.kind === "problem").slice(0, 3).map((f) => f.code.replace(/_/g, " "));
  return { points: cap(pts, 30), reason: top.length ? top.join(", ") : `${audit.findings.length} improvement opportunities` };
}

export function scoreLead(i: ScoreInput): ScoreBreakdown {
  const now = i.now ?? new Date();
  const reasons: string[] = [];
  const ind = i.industry ? INDUSTRIES[i.industry] : null;
  const reviews = i.reviewCount ?? 0;

  // 1. Website improvement opportunity (30)
  const web = websiteOpportunityPoints(i.website, i.audit);
  reasons.push(`website ${web.points}/30: ${web.reason}`);

  // 2. Potential purchasing ability (20): trade ticket size + business size (review volume)
  const sizePts = reviews >= 150 ? 10 : reviews >= 75 ? 8 : reviews >= 30 ? 6 : reviews >= 10 ? 4 : reviews >= 1 ? 2 : 0;
  const purchasing = cap((ind?.purchasingWeight ?? 6) + sizePts, 20);
  reasons.push(`purchasing ${purchasing}/20: ${ind?.label ?? "unknown trade"}, ${reviews} reviews`);

  // 3. Business activity & reputation (20): rating + review volume + recent reviews
  const r = i.rating ?? 0;
  const ratingPts = i.rating == null ? 0 : r >= 4.7 ? 8 : r >= 4.3 ? 7 : r >= 4.0 ? 5 : r >= 3.5 ? 3 : 1;
  const volumePts = reviews >= 50 ? 4 : reviews >= 10 ? 3 : reviews >= 1 ? 1 : 0;
  let recencyPts = 2; // unknown
  if (i.latestReviewAt) {
    const days = (now.getTime() - i.latestReviewAt.getTime()) / 86_400_000;
    recencyPts = days <= 90 ? 8 : days <= 180 ? 6 : days <= 365 ? 3 : 0;
  }
  const activity = cap(ratingPts + volumePts + recencyPts, 20);
  reasons.push(`activity ${activity}/20: rating ${i.rating ?? "n/a"}, ${i.latestReviewAt ? "latest review " + i.latestReviewAt.toISOString().slice(0, 10) : "review dates unknown"}`);

  // 4. Contact information available (15)
  const contact = cap((i.phone ? 5 : 0) + (i.email ? 5 : 0) + (i.contactFormUrl ? 3 : 0) + (i.ownerName ? 2 : 0), 15);
  reasons.push(
    `contact ${contact}/15: ${[i.phone && "phone", i.email && "email", i.contactFormUrl && "contact form", i.ownerName && "owner name"].filter(Boolean).join(", ") || "none"}`,
  );

  // 5. Recurring maintenance potential (15): trade + hosting need + active marketing
  const hostingNeed = !i.website ? 5 : web.points >= 15 ? 4 : 2;
  const recurring = cap((ind?.recurringWeight ?? 5) + hostingNeed + (reviews >= 30 ? 3 : reviews >= 10 ? 1 : 0), 15);
  reasons.push(`recurring ${recurring}/15`);

  return {
    total: web.points + purchasing + activity + contact + recurring,
    websiteOpportunity: web.points,
    purchasingAbility: purchasing,
    activityReputation: activity,
    contactAvailability: contact,
    recurringPotential: recurring,
    reasons,
  };
}

// ---------- pricing ----------

export interface PriceRecommendation {
  tier: "BASIC" | "PROFESSIONAL" | "ADVANCED";
  label: string;
  low: number;
  high: number;
  monthlyLow: number;
  monthlyHigh: number;
  /** Midpoints, used for pipeline revenue estimates. */
  estimate: number;
  monthlyEstimate: number;
  rationale: string;
}

const TIERS = {
  BASIC: { label: "Basic website", low: 500, high: 750, monthlyLow: 50, monthlyHigh: 75 },
  PROFESSIONAL: { label: "Professional service website", low: 750, high: 1200, monthlyLow: 75, monthlyHigh: 100 },
  ADVANCED: { label: "Advanced website", low: 1200, high: 2000, monthlyLow: 100, monthlyHigh: 150 },
} as const;

/** Recommend a price tier from the trade and how much the business likely needs. */
export function recommendPrice(i: { industry: IndustryKey | null; reviewCount: number | null; hasWebsite: boolean; serviceCount?: number }): PriceRecommendation {
  const order = ["BASIC", "PROFESSIONAL", "ADVANCED"] as const;
  let idx = order.indexOf(i.industry ? INDUSTRIES[i.industry].defaultTier : "PROFESSIONAL");
  const why: string[] = [`${i.industry ? INDUSTRIES[i.industry].label : "Service"} businesses usually need a ${TIERS[order[idx]].label.toLowerCase()}`];
  if ((i.reviewCount ?? 0) >= 100 && idx < 2) {
    idx++;
    why.push("an established business (100+ reviews) warrants more pages, galleries and quote forms");
  }
  if ((i.serviceCount ?? 0) >= 6 && idx < 2) {
    idx++;
    why.push("many distinct services need their own pages");
  }
  if (!i.hasWebsite) why.push("no existing site: includes domain/hosting setup");
  const t = TIERS[order[idx]];
  return {
    tier: order[idx],
    ...t,
    estimate: Math.round((t.low + t.high) / 2),
    monthlyEstimate: Math.round((t.monthlyLow + t.monthlyHigh) / 2),
    rationale: why.join("; ") + ".",
  };
}
