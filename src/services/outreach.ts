/**
 * Outreach rules shared by every channel (email, SMS, contact form):
 *  - Rule 2: one first message per business, plus at most one follow-up (MAX_FOLLOW_UPS),
 *    counted across ALL channels. Once the business replies it's a conversation and the cap
 *    no longer applies (opt-outs always do).
 *  - Rule 3: never contact a business whose website says no solicitation.
 *  - Rule 4: a contact form behind a CAPTCHA is never automated — it's marked "send by hand".
 */
import type { Config } from "../config.js";
import type { CRM } from "../crm/db.js";
import type { Communication, Lead, OutreachKind } from "../types.js";
import { SendRejectedError } from "./errors.js";

/** Outbound messages that count toward the cap: real (not dry-run), not failed, not replies. */
export function coldMessagesSent(comms: Communication[]): Communication[] {
  return comms.filter((c) => c.direction === "OUTBOUND" && c.status !== "FAILED" && c.provider !== "DRY_RUN" && c.kind !== "REPLY");
}

export function outreachAllowance(
  crm: CRM,
  cfg: Pick<Config, "outreach">,
  lead: Lead,
): { ok: true; kind: OutreachKind } | { ok: false; message: string } {
  if (lead.noSolicitation) return { ok: false, message: "This business's website says no solicitation (rule 3)." };
  if (lead.replied) return { ok: true, kind: "REPLY" };
  const sent = coldMessagesSent(crm.communicationsForLead(lead.id));
  if (sent.length === 0) return { ok: true, kind: "INITIAL" };
  if (sent.length <= cfg.outreach.maxFollowUps) return { ok: true, kind: "FOLLOW_UP" };
  return {
    ok: false,
    message: `Already contacted (${sent.length} messages: first message + ${cfg.outreach.maxFollowUps} follow-up). No more cold messages to this business (rule 2).`,
  };
}

export function requireOutreachAllowance(crm: CRM, cfg: Pick<Config, "outreach">, lead: Lead): OutreachKind {
  const a = outreachAllowance(crm, cfg, lead);
  if (!a.ok) throw new SendRejectedError("OUTREACH_LIMIT", a.message);
  return a.kind;
}

export type FormOutcome = "SENT" | "CAPTCHA" | "NO_FORM" | "NO_SOLICITATION";

/**
 * Record a contact-form outreach that was submitted (by you, or by Claude Code following
 * CLAUDE.md) after you approved it. CAPTCHA / no form → the lead is marked "send by hand".
 */
export function recordFormOutreach(
  crm: CRM,
  cfg: Pick<Config, "outreach">,
  input: { leadId: number; outcome: FormOutcome; body?: string; formUrl?: string | null; screenshotPath?: string | null; note?: string },
  now: Date = new Date(),
): { lead: Lead; communication: Communication | null } {
  const lead = crm.getLead(input.leadId);
  if (!lead) throw new SendRejectedError("LEAD_NOT_FOUND", `Lead ${input.leadId} not found.`);

  if (input.outcome === "NO_SOLICITATION") {
    // Rule 3: found on their contact page. Never contact them, on any channel.
    crm.updateLead(lead.id, { noSolicitation: true, sendByHand: false, ...(input.formUrl ? { contactFormUrl: input.formUrl } : {}) });
    crm.setStatus(lead.id, "skipped", `website says no solicitation${input.note ? `: ${input.note}` : ""}`, { force: true });
    return { lead: crm.getLead(lead.id)!, communication: null };
  }
  if (input.outcome !== "SENT") {
    crm.updateLead(lead.id, { sendByHand: true, ...(input.outcome === "CAPTCHA" ? { contactFormCaptcha: true } : {}), ...(input.formUrl ? { contactFormUrl: input.formUrl } : {}) });
    crm.logEvent(lead.id, "form.send_by_hand", input.outcome === "CAPTCHA" ? "contact form has a CAPTCHA — not automated" : `no contact form${input.note ? `: ${input.note}` : ""}`);
    return { lead: crm.getLead(lead.id)!, communication: null };
  }

  const body = (input.body ?? "").trim();
  if (!body) throw new SendRejectedError("INVALID_INPUT", "The message that was submitted is required.");
  if (lead.doNotContact) throw new SendRejectedError("DO_NOT_CONTACT", "This lead is marked do not contact.");
  if (lead.emailOptOut) throw new SendRejectedError("EMAIL_OPT_OUT", "This lead asked not to receive written outreach.");
  const draft = crm.latestDraft(lead.id);
  if (!draft?.approved) throw new SendRejectedError("INVALID_INPUT", "Approve this lead's outreach before recording a contact-form send.");
  const kind = requireOutreachAllowance(crm, cfg, lead);

  const sentAt = now.toISOString();
  const communication = crm.tx(() => {
    const c = crm.recordCommunication({
      leadId: lead.id, draftId: draft.id, direction: "OUTBOUND", channel: "FORM", provider: "MANUAL",
      recipient: input.formUrl ?? lead.contactFormUrl, body, status: "SENT", sentAt, kind,
    });
    crm.markContacted(lead.id, "FORM", sentAt, { kind, followUpDays: cfg.outreach.followUpDays });
    if (input.screenshotPath) crm.updateLead(lead.id, { shots: { ...(crm.getLead(lead.id)!.shots ?? {}), formSent: input.screenshotPath } });
    crm.logEvent(lead.id, "form.sent", `${kind.toLowerCase()} via ${input.formUrl ?? lead.contactFormUrl ?? "contact form"}`);
    return c;
  });
  return { lead: crm.getLead(lead.id)!, communication };
}

/** One status per lead, in the words of the tracker. */
export function outreachStatus(lead: Lead, comms: Communication[], now: Date = new Date()): string {
  if (lead.doNotContact || lead.status === "opted_out") return "opted out";
  if (lead.status === "closed") return "won";
  if (lead.status === "lost") return "rejected";
  if (lead.qualification === "EXCLUDED" || lead.status === "skipped") return "skipped";
  if (lead.status === "booked") return "booked";
  if (lead.status === "interested") return "interested";
  if (lead.replied || lead.status === "replied") return "replied";
  const sent = coldMessagesSent(comms);
  if (sent.length) {
    if (sent.length === 1 && lead.followUpAt && new Date(lead.followUpAt) <= now) return "follow-up due";
    return sent.length > 1 ? "followed up" : "contacted";
  }
  // Marked contacted by hand (e.g. after a phone call).
  if (lead.status === "sent" || lead.status === "delivered") return "contacted";
  if (lead.sendByHand && lead.previewStatus === "DEPLOYED") return "send by hand";
  if (lead.previewStatus === "DEPLOYED" || lead.previewStatus === "GENERATED") return "built";
  if (lead.qualification === "QUALIFIED") return "shortlisted";
  if (lead.qualification === "BELOW_THRESHOLD") return "below threshold";
  return "new";
}
