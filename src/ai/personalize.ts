import type { Config } from "../config.js";
import type { Lead } from "../types.js";
import {
  ClaudeService,
  type ClaudeUsage,
  type AnalyzeLeadInput,
  type LeadAnalysis,
  type ReplyClassification,
} from "./claude.js";

export type { ReplyClassification } from "./claude.js";

export interface Outreach {
  emailSubject: string;
  emailBody: string;
  smsBody: string;
  reasoning: string;
}

/** What the pipeline needs from the AI; swap in a fake for tests. */
export interface Personalizer {
  draft(lead: Lead): Promise<Outreach>;
  classifyReply(lead: Lead, reply: string, channel: "email" | "sms"): Promise<ReplyClassification>;
}

export function createClaudeService(cfg: Config, onUsage?: (u: ClaudeUsage) => void): ClaudeService {
  return new ClaudeService({
    onUsage,
    apiKey: process.env.ANTHROPIC_API_KEY || undefined,
    model: cfg.anthropicModel,
    effort: cfg.anthropicEffort,
    agency: {
      agencyName: cfg.sender.company,
      senderName: cfg.sender.name,
      senderTitle: cfg.sender.title,
      offer: cfg.sender.offer,
      bookingUrl: cfg.sender.bookingUrl,
    },
  });
}

/**
 * Build the Claude input for a CRM lead from what we've stored about it. Scraped
 * values are clipped to the input schema's limits, so an unusually long scraped
 * field can't turn into a confusing "invalid request" error.
 */
export function leadToInput(lead: Lead, overrides: Partial<AnalyzeLeadInput> = {}): AnalyzeLeadInput & { contactName: string } {
  const c = (v: string | null | undefined, n: number) => (v ?? "").trim().slice(0, n);
  const issues = (lead.audit?.findings ?? []).map((f) => c(f.detail, 500)).slice(0, 40);
  return {
    businessName: c(lead.businessName, 200) || "Unknown business",
    website: c(lead.website, 500),
    industry: c(lead.industry, 120),
    city: c(lead.city, 120),
    description: c(lead.description, 4000),
    knownWebsiteIssues: issues,
    notes: c(lead.notes, 4000),
    contactName: c(lead.contactName, 120),
    ...Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined)),
  };
}

/** Pipeline adapter over ClaudeService: one email + one SMS per lead, plus reply triage. */
export class ClaudePersonalizer implements Personalizer {
  constructor(private claude: ClaudeService) {}

  async draft(lead: Lead): Promise<Outreach> {
    const analysis: LeadAnalysis | undefined = lead.analysis ?? undefined;
    const input = { lead: leadToInput(lead), analysis };
    const [email, sms] = await Promise.all([this.claude.generateColdEmail(input), this.claude.generateColdSMS(input)]);
    return { emailSubject: email.subject, emailBody: email.body, smsBody: sms.message, reasoning: analysis?.reasonForContacting ?? "" };
  }

  classifyReply(lead: Lead, reply: string, channel: "email" | "sms"): Promise<ReplyClassification> {
    return this.claude.classifyReply({
      replyText: reply,
      channel: channel === "email" ? "EMAIL" : "SMS",
      businessName: lead.businessName,
    });
  }
}
