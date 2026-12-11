/**
 * CRM pipeline stages, in order. A lead only ever moves forward through the
 * outreach stages (sent → delivered → replied → interested → booked → closed);
 * terminal side-stages (lost, opted_out, bounced) can be reached from anywhere.
 */
export const PIPELINE = [
  "new",
  "enriched",
  "drafted",
  "pending_approval",
  "approved",
  "sent",
  "delivered",
  "replied",
  "interested",
  "booked",
  "closed",
] as const;

export const SIDE_STAGES = ["skipped", "lost", "opted_out", "bounced"] as const;

export type PipelineStage = (typeof PIPELINE)[number];
export type SideStage = (typeof SIDE_STAGES)[number];
export type LeadStatus = PipelineStage | SideStage;

/** Pipeline-level channel name (rules, scheduling). */
export type Channel = "email" | "sms";

// ---------- communications (stored with these exact uppercase values) ----------

export type CommDirection = "OUTBOUND" | "INBOUND";
/** FORM = a message sent through the business's own website contact form. */
export type CommChannel = "EMAIL" | "SMS" | "FORM";
export type OutreachKind = "INITIAL" | "FOLLOW_UP" | "REPLY";
export type CommProvider = "RESEND" | "GMAIL" | "TWILIO" | "DRY_RUN" | "MANUAL" | "INBOUND_HOOK";
export type CommStatus = "QUEUED" | "SENT" | "DELIVERED" | "FAILED" | "BOUNCED" | "RECEIVED";

export const toCommChannel = (c: Channel): CommChannel => (c === "email" ? "EMAIL" : "SMS");
export const fromCommChannel = (c: Exclude<CommChannel, "FORM">): Channel => (c === "EMAIL" ? "email" : "sms");

/** Per-channel delivery state on the lead. null = never sent on this channel. */
export type EmailStatus = "SENT" | "DELIVERED" | "BOUNCED" | "COMPLAINED";
export type SmsStatus = "SENT" | "DELIVERED" | "FAILED" | "UNDELIVERED";

export interface ReplyClassificationRecord {
  classification: string;
  sentiment: string;
  recommendedAction: string;
  shouldPauseSequence: boolean;
  /** "keyword" for compliance keywords (STOP, HELP…), "claude" for AI triage. */
  source: "keyword" | "claude";
  classifiedAt: string;
}

export interface Communication {
  id: number;
  leadId: number;
  draftId: number | null;
  campaignId: string | null;
  direction: CommDirection;
  channel: CommChannel;
  provider: CommProvider;
  providerMessageId: string | null;
  /** Recipient address/number for outbound; our address/number for inbound. */
  recipient: string | null;
  /** Our from-address/number for outbound; the lead's address/number for inbound. */
  sender: string | null;
  subject: string | null;
  body: string;
  status: CommStatus;
  error: string | null;
  classification: ReplyClassificationRecord | null;
  /** Outbound only: first message, the one allowed follow-up, or a reply in a conversation the lead started. */
  kind: OutreachKind | null;
  /** When the provider accepted it (outbound) or we received it (inbound). */
  sentAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LeadAnalysisRecord {
  leadScore: number;
  websiteScore: number;
  quality: "LOW" | "MEDIUM" | "HIGH";
  summary: string;
  painPoints: string[];
  recommendedOffer: string;
  recommendedChannel: "EMAIL" | "SMS" | "BOTH";
  reasonForContacting: string;
  analyzedAt?: string;
}

export interface LeadShots {
  oldDesktop?: string;
  oldMobile?: string;
  previewDesktop?: string;
  previewMobile?: string;
  liveDesktop?: string;
  liveMobile?: string;
  /** Confirmation page after a contact-form submission. */
  formSent?: string;
}

export interface LeadReview {
  firstName: string;
  rating: number | null;
  text: string;
  publishTime: string | null;
}

export interface LeadPhoto {
  name: string;
  widthPx: number | null;
  heightPx: number | null;
  attributions: { displayName: string; uri: string | null }[];
}

export interface LeadScoreBreakdown {
  total: number;
  websiteOpportunity: number;
  purchasingAbility: number;
  activityReputation: number;
  contactAvailability: number;
  recurringPotential: number;
  reasons: string[];
}

export interface LeadPrice {
  tier: "BASIC" | "PROFESSIONAL" | "ADVANCED";
  label: string;
  low: number;
  high: number;
  monthlyLow: number;
  monthlyHigh: number;
  estimate: number;
  monthlyEstimate: number;
  rationale: string;
}

export interface Campaign {
  id: number;
  name: string;
  centerLabel: string;
  centerLat: number | null;
  centerLng: number | null;
  radiusMiles: number;
  areas: string[];
  industries: string[];
  targetCount: number;
  maxSearchRequests: number;
  maxCostUsd: number;
  qualifyScore: number;
  status: "DRAFT" | "RUNNING" | "DONE" | "STOPPED" | "FAILED";
  stats: CampaignStats;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CampaignStats {
  searches: number;
  found: number;
  duplicates: number;
  excluded: Record<string, number>;
  belowThreshold: number;
  qualified: number;
  costUsd: number;
  log: string[];
}

export interface WebsiteFinding {
  kind: "problem" | "opportunity";
  code: string;
  detail: string;
}

export interface WebsiteAudit {
  url: string;
  reachable: boolean;
  https: boolean;
  loadMs: number | null;
  pageKb: number | null;
  title: string | null;
  metaDescription: string | null;
  findings: WebsiteFinding[];
}

export interface RawBusiness {
  businessName: string;
  phone?: string | null;
  website?: string | null;
  industry?: string | null;
  city?: string | null;
  address?: string | null;
  source: string;
  sourceId?: string | null;
  rating?: number | null;
  reviewCount?: number | null;
}

export interface Lead {
  id: number;
  businessName: string;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  industry: string | null;
  city: string | null;
  address: string | null;
  source: string;
  sourceId: string | null;
  rating: number | null;
  reviewCount: number | null;
  /** Free-text description of the business (from the user or the source). */
  description: string | null;
  audit: WebsiteAudit | null;
  /** Latest Claude lead analysis, if one has been run. */
  analysis: LeadAnalysisRecord | null;
  score: number | null;
  status: LeadStatus;
  smsConsent: boolean;
  /** Contact preferences. Only a manual change clears these once set. */
  emailOptOut: boolean;
  smsOptOut: boolean;
  doNotContact: boolean;
  emailStatus: EmailStatus | null;
  smsStatus: SmsStatus | null;
  lastContactedAt: string | null;
  /** The lead has replied on any channel. */
  replied: boolean;
  /** Automated follow-ups are paused (set on any reply). */
  sequencePaused: boolean;
  lastReplyClassification: ReplyClassificationRecord | null;
  notes: string | null;

  // ---------- campaign / lead-generator fields ----------
  /** Industry key (hvac, plumbing, roofing, landscaping, general_contractor, auto_detailing, electrical). */
  category: string | null;
  googleMapsUrl: string | null;
  lat: number | null;
  lng: number | null;
  /** Distance from the campaign centre, miles. */
  distanceMiles: number | null;
  hours: string[] | null;
  /** Up to 5 real Google reviews (verbatim). */
  reviews: LeadReview[] | null;
  /** Google listing photos (resource names + required attributions). */
  photos: LeadPhoto[] | null;
  /** 100-point qualification score. */
  leadScore: number | null;
  scoreBreakdown: LeadScoreBreakdown | null;
  qualification: "QUALIFIED" | "BELOW_THRESHOLD" | "EXCLUDED" | null;
  exclusionReason: string | null;
  price: LeadPrice | null;
  contactFormUrl: string | null;
  contactFormCaptcha: boolean;
  /** The business's site says no solicitation: never contact (rule 3). */
  noSolicitation: boolean;
  /** No automatable channel (CAPTCHA, no form, no email): contact by hand. */
  sendByHand: boolean;
  previewUrl: string | null;
  previewPath: string | null;
  previewStatus: "GENERATED" | "DEPLOYED" | "FAILED" | null;
  previewUpdatedAt: string | null;
  followUpAt: string | null;
  /** Agreed project price and monthly maintenance once won. */
  dealValue: number | null;
  monthlyValue: number | null;
  slug: string | null;
  previewSiteId: string | null;
  previewSiteName: string | null;
  /** Screenshot file paths: old site and preview, desktop and phone. */
  shots: LeadShots | null;
  createdAt: string;
  updatedAt: string;
}

export interface Draft {
  id: number;
  leadId: number;
  emailSubject: string;
  emailBody: string;
  smsBody: string;
  reasoning: string;
  approved: boolean;
  decision: string | null;
  createdAt: string;
  /** Contact-form note (2–4 sentences, preview link on its own line). */
  formBody: string;
  followUpEmailSubject: string;
  followUpEmailBody: string;
  followUpSmsBody: string;
  /** Talking points for a phone call (leads with no email or usable form). */
  callScript: string;
  /** The preview link these messages point to. */
  previewUrl: string | null;
}
