import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { CRM } from "../src/crm/db.js";
import { Pipeline } from "../src/pipeline.js";
import { ClaudeService, enforceOutreach, type ClaudeClient } from "../src/ai/claude.js";
import { csvCell, leadsCsv, writeLeadsCsv, CSV_COLUMNS } from "../src/campaigns/export.js";
import { outreachAllowance } from "../src/services/outreach.js";
import { DryRunEmailSender } from "../src/channels/email.js";
import { SendRejectedError } from "../src/services/errors.js";
import { createApp } from "../src/web/server.js";
import { RecordingEmailSender, RecordingSmsSender, testConfig } from "./helpers.js";

const NOW = new Date("2026-12-11T18:00:00Z");
const PREVIEW = "https://garcia-heating-air-preview.netlify.app";
const sender = { name: "Simaila Jobe", title: "Co-Founder / Web Designer", agency: "Keystone Web Agency", email: "hello@keystonewebagency.com", phone: "(714) 555-0100", website: "https://keystonewebagency.com" };

test("enforceOutreach: preview link on its own line, form note signed with the first name, link in every SMS", () => {
  const out = enforceOutreach(
    {
      email: { subject: "A new site\nfor Garcia", body: `Hi Maria, I'm Simaila from Keystone Web Agency. I rebuilt your site: ${PREVIEW} — have a look.\n\nSimaila Jobe\nKeystone Web Agency` },
      sms: "Hi, Simaila from Keystone Web Agency here, I made Garcia Heating a new website preview.",
      contactForm: "Hi Maria, I'm Simaila, a web designer in Eastvale. Your reviews mention same-day AC repair, so I built Garcia a new version of its website. Simaila",
      followUpEmail: { subject: "Following up", body: `Quick follow-up on the preview: ${PREVIEW}\n\nSimaila` },
      followUpSms: `Following up on the site preview ${PREVIEW}`,
      callScript: "  Intro\nWhy calling  ",
    },
    { previewUrl: PREVIEW, sender },
  );
  assert.equal(out.email.subject, "A new site for Garcia");
  assert.match(out.email.body, new RegExp(`\\n\\n${PREVIEW.replace(/[.]/g, "\\.")}\\n\\nSimaila Jobe`));
  assert.match(out.contactForm, new RegExp(`\\n\\n${PREVIEW.replace(/[.]/g, "\\.")}`));
  assert.match(out.contactForm, /\nSimaila$/);
  assert.ok(out.sms.endsWith(PREVIEW));
  assert.equal(out.callScript, "Intro\nWhy calling");
});

function claudeReturning(pkg: unknown, seen: Record<string, unknown>[]) {
  const client = {
    beta: {
      messages: {
        parse: async (params: Record<string, unknown>) => {
          seen.push(params);
          const format = (params.output_config as { format: { parse: (s: string) => unknown } }).format;
          return { stop_reason: "end_turn", parsed_output: format.parse(JSON.stringify(pkg)), content: [], model: "claude-opus-5-5", usage: { input_tokens: 2000, output_tokens: 900 } };
        },
        stream: () => {
          throw new Error("not used");
        },
      },
    },
  } as unknown as ClaudeClient;
  return new ClaudeService({ client, agency: { agencyName: "Keystone Web Agency", senderName: "Simaila Jobe", senderTitle: "Co-Founder", offer: "", bookingUrl: "" } });
}

const PKG = {
  email: { subject: "A new website for Garcia Heating & Air", body: `Hi Maria,\n\nI'm Simaila from Keystone Web Agency. Your reviews mention same-day AC repair, so I built Garcia a new site around that.\n\n${PREVIEW}\n\nSimaila Jobe\nCo-Founder / Web Designer, Keystone Web Agency` },
  sms: `Hi Maria, Simaila from Keystone Web Agency. I built Garcia Heating a new website preview: ${PREVIEW}`,
  contactForm: `Hi Maria, I'm Simaila, a web designer in Eastvale. Your reviews keep mentioning same-day AC repair, so I built Garcia a new version of its website.\n\n${PREVIEW}\n\nSimaila`,
  followUpEmail: { subject: "Re: your new website", body: `Hi Maria, just checking you saw the preview.\n\n${PREVIEW}\n\nSimaila` },
  followUpSms: `Hi Maria, checking you saw the site preview: ${PREVIEW}`,
  callScript: "Intro: Simaila, Keystone Web Agency\nBuilt a free preview\nOffer to text the link",
};

function world(over: { dryRunEmail?: boolean } = {}) {
  const cfg = testConfig();
  cfg.sender.name = "Simaila Jobe";
  cfg.sender.title = "Co-Founder / Web Designer";
  const crm = new CRM(":memory:");
  const seen: Record<string, unknown>[] = [];
  const claude = claudeReturning(PKG, seen);
  const email = over.dryRunEmail ? new DryRunEmailSender() : new RecordingEmailSender();
  const sms = new RecordingSmsSender();
  let clock = NOW;
  const pipeline = new Pipeline({ cfg, crm, claude, personalizer: null, email, sms, now: () => clock });
  const { lead } = crm.upsertBusiness({ businessName: "Garcia Heating & Air", phone: "(951) 555-0100", website: "http://garcia-hvac.com", city: "Corona", address: "1 Main St, Corona, CA 92880, USA", source: "google_places", sourceId: "g1" });
  crm.updateLead(lead.id, {
    email: "maria@garcia-hvac.com", contactName: "Maria Garcia", category: "hvac", qualification: "QUALIFIED", leadScore: 86,
    price: { tier: "PROFESSIONAL", label: "Professional service website", low: 750, high: 1200, monthlyLow: 75, monthlyHigh: 100, estimate: 975, monthlyEstimate: 88, rationale: "" },
    reviews: [{ firstName: "Maria", rating: 5, text: "Same-day AC repair, great price.", publishTime: null }],
    audit: { url: "", reachable: true, https: false, loadMs: 900, pageKb: 40, title: "x", metaDescription: null, findings: [{ kind: "problem", code: "not_mobile_friendly", detail: "No mobile viewport tag." }] },
  });
  return { cfg, crm, pipeline, seen, email, sms, leadId: lead.id, setClock: (d: Date) => (clock = d) };
}

test("draftOutreach: needs a deployed preview; saves the full package unapproved; sends nothing", async () => {
  const w = world();
  await assert.rejects(w.pipeline.draftOutreach(w.leadId), /Deploy the preview first/);
  w.crm.updateLead(w.leadId, { previewUrl: PREVIEW, previewStatus: "DEPLOYED" });
  const d = await w.pipeline.draftOutreach(w.leadId);
  assert.equal(d.approved, false);
  assert.equal(d.previewUrl, PREVIEW);
  for (const k of ["emailBody", "smsBody", "formBody", "followUpEmailBody", "followUpSmsBody"] as const) assert.ok(d[k].includes(PREVIEW), k);
  assert.match(d.callScript, /Offer to text the link/);
  assert.equal(w.crm.getLead(w.leadId)!.status, "pending_approval");
  assert.equal(w.email.sent.length + w.sms.sent.length, 0);
  const user = String((w.seen[0].messages as { content: string }[])[0].content);
  assert.match(user, /preview_link: https:\/\/garcia-heating-air-preview\.netlify\.app/);
  assert.match(user, /No mobile viewport tag/);
  assert.match(user, /Google review by Maria: "Same-day AC repair/);
  assert.match(String(w.seen[0].system), /Simaila Jobe, Co-Founder \/ Web Designer, Keystone Web Agency/);

  w.crm.updateLead(w.leadId, { noSolicitation: true });
  await assert.rejects(w.pipeline.draftOutreach(w.leadId), /no solicitation/);
});

test("rule 2: one first message + one follow-up across all channels; replies aren't capped; dry runs don't count", async () => {
  const w = world();
  const lead = () => w.crm.getLead(w.leadId)!;
  w.crm.setContactPreferences(w.leadId, { smsConsent: true }, "test");

  await w.pipeline.sendEmail({ leadId: w.leadId, email: "maria@garcia-hvac.com", subject: "Hi", body: "First" });
  assert.equal(w.crm.communicationsForLead(w.leadId)[0].kind, "INITIAL");
  assert.equal(lead().followUpAt, new Date(NOW.getTime() + 6 * 86_400_000).toISOString(), "follow-up due in 6 days");

  w.setClock(new Date(NOW.getTime() + 7 * 86_400_000));
  assert.deepEqual(w.pipeline.followUpsDue().map((x) => x.lead.id), [w.leadId]);
  await w.pipeline.sendSms({ leadId: w.leadId, phone: "(951) 555-0100", message: "Following up" });
  assert.equal(w.crm.communicationsForLead(w.leadId)[1].kind, "FOLLOW_UP");
  assert.equal(lead().followUpAt, null, "no further follow-up scheduled");
  assert.deepEqual(w.pipeline.followUpsDue(), []);

  await assert.rejects(w.pipeline.sendEmail({ leadId: w.leadId, email: "maria@garcia-hvac.com", subject: "Again", body: "Third" }), (e: unknown) => e instanceof SendRejectedError && e.code === "OUTREACH_LIMIT");
  w.crm.saveDraft(w.leadId, { emailSubject: "s", emailBody: "b", smsBody: "", reasoning: "", formBody: "note" });
  w.crm.decideDraft(w.crm.latestDraft(w.leadId)!.id, true, "test");
  assert.throws(() => w.pipeline.recordForm({ leadId: w.leadId, outcome: "SENT", body: "note" }), /OUTREACH_LIMIT|No more cold messages/);

  // Once they reply it's a conversation: replying is allowed.
  w.crm.markReplied(w.leadId);
  const r = await w.pipeline.sendEmail({ leadId: w.leadId, email: "maria@garcia-hvac.com", subject: "Re: preview", body: "Thanks for getting back to me" });
  assert.equal(r.communication.kind, "REPLY");
  assert.equal(outreachAllowance(w.crm, w.cfg, lead()).ok, true);

  // Dry runs never use up the allowance.
  const d = world({ dryRunEmail: true });
  for (let i = 0; i < 3; i++) await d.pipeline.sendEmail({ leadId: d.leadId, email: "maria@garcia-hvac.com", subject: `t${i}`, body: "dry" });
  assert.deepEqual(outreachAllowance(d.crm, d.cfg, d.crm.getLead(d.leadId)!), { ok: true, kind: "INITIAL" });
});

test("contact-form recording: needs approval; CAPTCHA → send by hand; SENT counts as first contact", () => {
  const w = world();
  assert.throws(() => w.pipeline.recordForm({ leadId: w.leadId, outcome: "SENT", body: "note" }), /Approve this lead's outreach/);
  const blocked = w.pipeline.recordForm({ leadId: w.leadId, outcome: "CAPTCHA", formUrl: "http://garcia-hvac.com/contact" });
  assert.equal(blocked.lead.sendByHand, true);
  assert.equal(blocked.lead.contactFormCaptcha, true);
  assert.equal(blocked.communication, null);

  w.crm.saveDraft(w.leadId, { emailSubject: "s", emailBody: "b", smsBody: "", reasoning: "", formBody: "Hi Maria…" });
  w.crm.decideDraft(w.crm.latestDraft(w.leadId)!.id, true, "test");
  const sent = w.pipeline.recordForm({ leadId: w.leadId, outcome: "SENT", body: "Hi Maria…", formUrl: "http://garcia-hvac.com/contact", screenshotPath: "data/shots/garcia-form-sent.png" });
  assert.equal(sent.communication?.channel, "FORM");
  assert.equal(sent.communication?.kind, "INITIAL");
  assert.equal(sent.lead.status, "sent");
  assert.equal(sent.lead.shots?.formSent, "data/shots/garcia-form-sent.png");
  assert.ok(sent.lead.followUpAt);
  w.crm.optOut(w.leadId, { email: true }, "test");
  assert.throws(() => w.pipeline.recordForm({ leadId: w.leadId, outcome: "SENT", body: "x" }), /written outreach/);
});

test("leads.csv: tracker columns, statuses, formula injection neutralised, atomic file write", async () => {
  assert.equal(csvCell("=HYPERLINK(\"http://evil\",\"x\")"), `"'=HYPERLINK(""http://evil"",""x"")"`);
  assert.equal(csvCell("+1 951 555 0100"), "'+1 951 555 0100");
  assert.equal(csvCell("plain"), "plain");
  const w = world();
  w.crm.updateLead(w.leadId, { previewUrl: PREVIEW, previewStatus: "DEPLOYED" });
  await w.pipeline.draftOutreach(w.leadId);
  const { lead: evil } = w.crm.upsertBusiness({ businessName: "=cmd|' /C calc'!A0", phone: "(951) 555-0199", source: "t", sourceId: "e" });
  w.crm.updateLead(evil.id, { qualification: "EXCLUDED", exclusionReason: "franchise (x)" });
  const csv = leadsCsv(w.crm, undefined, NOW);
  const [header, first] = csv.split("\r\n");
  assert.equal(header, CSV_COLUMNS.join(","));
  assert.match(first, /^\d+,Garcia Heating & Air,Maria Garcia,hvac,Corona,/);
  assert.match(first, /built/);
  assert.match(first, /\$750–\$1200 \(Professional service website\)/);
  assert.match(csv, /'=cmd\|' \/C calc'!A0/, "formula neutralised");
  const dir = mkdtempSync(path.join(tmpdir(), "keystone-csv-"));
  try {
    const file = writeLeadsCsv(w.crm, dir);
    assert.ok(readFileSync(file, "utf8").startsWith("﻿id,business_name"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("API: tracker filters, deal closing, revenue, usage and CSV export", async () => {
  const w = world();
  w.crm.updateLead(w.leadId, { previewUrl: PREVIEW, previewStatus: "DEPLOYED" });
  const server = createApp(w.cfg, w.pipeline, null, null, null).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (m: string, p: string, body?: unknown) => {
    const res = await fetch(base + p, { method: m, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
  };
  try {
    const tracker = JSON.parse((await call("GET", "/api/tracker?qualification=QUALIFIED&minScore=80")).text);
    assert.equal(tracker.length, 1);
    assert.equal(tracker[0].outreachStatus, "built");
    assert.equal(tracker[0].draftStatus, "none");
    assert.deepEqual(tracker[0].topProblems, ["No mobile viewport tag."]);
    assert.equal(JSON.parse((await call("GET", "/api/tracker?minScore=90")).text).length, 0);

    let rev = JSON.parse((await call("GET", "/api/revenue")).text);
    assert.deepEqual([rev.pipeline.leads, rev.pipeline.projectValue, rev.pipeline.monthlyValue], [1, 975, 88]);
    assert.equal((await call("POST", `/api/leads/${w.leadId}/deal`, { dealValue: 1100, monthlyValue: 100 })).status, 200);
    rev = JSON.parse((await call("GET", "/api/revenue")).text);
    assert.deepEqual(rev.won, { deals: 1, projectValue: 1100, mrr: 100 });
    assert.equal(rev.pipeline.leads, 0);
    assert.equal(JSON.parse((await call("GET", "/api/tracker")).text)[0].outreachStatus, "won");

    w.crm.recordUsage({ provider: "GOOGLE_PLACES", operation: "searchText", costUsd: 0.035 });
    const usage = JSON.parse((await call("GET", "/api/usage")).text);
    assert.equal(usage.allTime.lines[0].operation, "searchText");

    const csv = await call("GET", "/api/export/leads.csv");
    assert.equal(csv.status, 200);
    assert.match(csv.text, /Garcia Heating & Air/);
    assert.equal((await call("POST", "/api/campaigns", { centerLabel: "Eastvale, CA" })).status, 503, "no Places key → campaigns unavailable");
    assert.equal((await call("POST", `/api/leads/${w.leadId}/form`, { outcome: "MAYBE" })).status, 400);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("API: editing approved messages needs approving again; lead API reports outreach allowance", async () => {
  const w = world();
  w.crm.updateLead(w.leadId, { previewUrl: PREVIEW, previewStatus: "DEPLOYED" });
  await w.pipeline.draftOutreach(w.leadId);
  w.pipeline.approve(w.leadId);
  const server = createApp(w.cfg, w.pipeline, null, null, null).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (m: string, p: string, body?: unknown) => (await fetch(base + p, { method: m, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })).json();
  try {
    let lead = await call("GET", `/api/leads/${w.leadId}`);
    assert.equal(lead.draft.approved, true);
    assert.deepEqual(lead.allowance, { ok: true, kind: "INITIAL" });
    assert.equal(lead.outreachStatus, "built");
    assert.equal(lead.previewFilesExist, false);
    // Saving identical text keeps the approval.
    await call("PUT", `/api/leads/${w.leadId}/draft`, { smsBody: lead.draft.smsBody });
    assert.equal(w.crm.latestDraft(w.leadId)!.approved, true);
    // Changing it doesn't.
    await call("PUT", `/api/leads/${w.leadId}/draft`, { smsBody: lead.draft.smsBody + " Thanks!" });
    lead = await call("GET", `/api/leads/${w.leadId}`);
    assert.equal(lead.draft.approved, false);
    assert.equal(lead.status, "pending_approval");
    assert.match(lead.draft.decision, /edited after approval/);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("sendFollowUp: approved stored follow-up, only after the first message, only once due, only once", async () => {
  const w = world();
  const draft = w.crm.saveDraft(w.leadId, {
    emailSubject: "A new site for Garcia", emailBody: `First ${PREVIEW}`, smsBody: "", reasoning: "",
    followUpEmailSubject: "", followUpEmailBody: `Checking you saw it ${PREVIEW}`, followUpSmsBody: "",
  });
  await assert.rejects(w.pipeline.sendFollowUp(w.leadId, "email"), /Approve this lead's outreach/);
  w.crm.decideDraft(draft.id, true, "test");
  await assert.rejects(w.pipeline.sendFollowUp(w.leadId, "email"), /first message hasn't been sent/);
  await w.pipeline.sendEmail({ leadId: w.leadId, email: "maria@garcia-hvac.com", subject: draft.emailSubject, body: draft.emailBody });
  await assert.rejects(w.pipeline.sendFollowUp(w.leadId, "email"), /isn't due until/);
  await assert.rejects(w.pipeline.sendFollowUp(w.leadId, "sms"), /isn't due until/);
  w.setClock(new Date(NOW.getTime() + 7 * 86_400_000));
  await assert.rejects(w.pipeline.sendFollowUp(w.leadId, "sms"), /No follow-up text drafted/);
  const r = await w.pipeline.sendFollowUp(w.leadId, "email");
  assert.equal(r.communication.kind, "FOLLOW_UP");
  assert.equal(r.communication.subject, "Re: A new site for Garcia");
  assert.match(r.communication.body, /Checking you saw it/);
  await assert.rejects(w.pipeline.sendFollowUp(w.leadId, "email"), (e: unknown) => e instanceof SendRejectedError && e.code === "OUTREACH_LIMIT");
  assert.equal(w.email.sent.length, 2);
});

test("contact page says no solicitation: lead is skipped and can never be contacted", async () => {
  const w = world();
  w.crm.updateLead(w.leadId, { previewUrl: PREVIEW, previewStatus: "DEPLOYED" });
  const { lead } = w.pipeline.recordForm({ leadId: w.leadId, outcome: "NO_SOLICITATION", formUrl: "http://garcia-hvac.com/contact", note: "No solicitors please" });
  assert.equal(lead.noSolicitation, true);
  assert.equal(lead.status, "skipped");
  assert.equal(outreachAllowance(w.crm, w.cfg, lead).ok, false);
  await assert.rejects(w.pipeline.draftOutreach(w.leadId), /no solicitation/);
  await assert.rejects(w.pipeline.sendEmail({ leadId: w.leadId, email: "maria@garcia-hvac.com", subject: "Hi", body: "Hello" }), (e: unknown) => e instanceof SendRejectedError && e.code === "OUTREACH_LIMIT");
});
