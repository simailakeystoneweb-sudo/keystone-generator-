import { renameSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { CRM } from "../crm/db.js";
import { coldMessagesSent, outreachStatus } from "../services/outreach.js";
import type { Lead } from "../types.js";

/**
 * leads.csv — the tracker for every campaign. One row per business (all campaigns).
 * Cells are protected against spreadsheet formula injection: scraped text such as a
 * review or business name starting with "=" could otherwise run as a formula in
 * Excel / Google Sheets.
 */
export const CSV_COLUMNS = [
  "id", "business_name", "owner_or_decision_maker", "category", "city", "address", "phone", "public_email", "website",
  "google_maps_url", "google_rating", "google_reviews", "distance_miles", "website_weaknesses", "lead_score", "score_breakdown",
  "qualification", "exclusion_reason", "preview_url", "recommended_price", "recommended_monthly", "outreach_message",
  "outreach_status", "sent_date", "follow_up_date", "last_contacted", "replied", "deal_value", "monthly_value", "send_by_hand",
  "contact_form_url", "form_has_captcha", "no_solicitation", "campaigns",
] as const;

export function csvCell(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function leadRow(crm: CRM, lead: Lead, now = new Date()): Record<(typeof CSV_COLUMNS)[number], unknown> {
  const comms = crm.communicationsForLead(lead.id);
  const sent = coldMessagesSent(comms);
  const draft = crm.latestDraft(lead.id);
  const b = lead.scoreBreakdown;
  const weaknesses = lead.website
    ? (lead.audit?.findings ?? []).filter((f) => f.kind === "problem").slice(0, 3).map((f) => f.detail)
    : ["No website"];
  return {
    id: lead.id,
    business_name: lead.businessName,
    owner_or_decision_maker: lead.contactName,
    category: lead.category ?? lead.industry,
    city: lead.city,
    address: lead.address,
    phone: lead.phone,
    public_email: lead.email,
    website: lead.website,
    google_maps_url: lead.googleMapsUrl,
    google_rating: lead.rating,
    google_reviews: lead.reviewCount,
    distance_miles: lead.distanceMiles,
    website_weaknesses: weaknesses.join(" | "),
    lead_score: lead.leadScore ?? lead.score,
    score_breakdown: b ? `web ${b.websiteOpportunity}/30, buy ${b.purchasingAbility}/20, activity ${b.activityReputation}/20, contact ${b.contactAvailability}/15, recurring ${b.recurringPotential}/15` : "",
    qualification: lead.qualification,
    exclusion_reason: lead.exclusionReason,
    preview_url: lead.previewUrl,
    recommended_price: lead.price ? `$${lead.price.low}–$${lead.price.high} (${lead.price.label})` : "",
    recommended_monthly: lead.price ? `$${lead.price.monthlyLow}–$${lead.price.monthlyHigh}/mo` : "",
    outreach_message: draft ? draft.formBody || draft.emailBody : "",
    outreach_status: outreachStatus(lead, comms, now),
    sent_date: sent[0]?.sentAt?.slice(0, 10) ?? "",
    follow_up_date: lead.followUpAt?.slice(0, 10) ?? "",
    last_contacted: lead.lastContactedAt?.slice(0, 10) ?? "",
    replied: lead.replied ? "yes" : "no",
    deal_value: lead.dealValue,
    monthly_value: lead.monthlyValue,
    send_by_hand: lead.sendByHand ? "yes" : "no",
    contact_form_url: lead.contactFormUrl,
    form_has_captcha: lead.contactFormCaptcha ? "yes" : "no",
    no_solicitation: lead.noSolicitation ? "yes" : "no",
    campaigns: crm.campaignIdsForLead(lead.id).join(" "),
  };
}

export function leadsCsv(crm: CRM, leads: Lead[] = crm.listLeads({ limit: 100_000 }), now = new Date()): string {
  const lines = [CSV_COLUMNS.join(",")];
  const sorted = [...leads].sort((a, b) => (b.leadScore ?? -1) - (a.leadScore ?? -1) || a.id - b.id);
  for (const l of sorted) {
    const row = leadRow(crm, l, now);
    lines.push(CSV_COLUMNS.map((c) => csvCell(row[c])).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

/** Rewrite DATA_DIR/leads.csv atomically (never a half-written file). */
export function writeLeadsCsv(crm: CRM, dataDir: string): string {
  mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, "leads.csv");
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, "﻿" + leadsCsv(crm)); // BOM so Excel reads UTF-8 names correctly
  renameSync(tmp, file);
  return file;
}

/** Keeps leads.csv current: rewrites it whenever leads or communications change. */
export class CsvMirror {
  private last = "";
  private timer: NodeJS.Timeout | null = null;

  constructor(private crm: CRM, private dataDir: string) {}

  private fingerprint(): string {
    const r = this.crm.db
      .prepare("SELECT (SELECT MAX(updated_at) FROM leads) AS l, (SELECT COUNT(*) || ':' || MAX(updated_at) FROM communications) AS c, (SELECT COUNT(*) FROM drafts) AS d")
      .get() as Record<string, unknown>;
    return `${r.l}|${r.c}|${r.d}`;
  }

  /** Write now if anything changed since the last write. Returns the file path when written. */
  sync(force = false): string | null {
    const fp = this.fingerprint();
    if (!force && fp === this.last) return null;
    this.last = fp;
    return writeLeadsCsv(this.crm, this.dataDir);
  }

  start(intervalMs = 15_000): void {
    this.timer ??= setInterval(() => {
      try {
        this.sync();
      } catch (err) {
        console.error("[leads.csv]", err);
      }
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
