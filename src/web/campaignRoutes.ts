import express, { type Request, type Response } from "express";
import { z } from "zod";
import type { Config } from "../config.js";
import type { CampaignManager } from "../campaigns/manager.js";
import { INDUSTRIES, INDUSTRY_KEYS } from "../campaigns/industries.js";
import { leadsCsv } from "../campaigns/export.js";
import type { Pipeline } from "../pipeline.js";
import { ProviderSendError, SendRejectedError } from "../services/errors.js";
import { coldMessagesSent, outreachStatus } from "../services/outreach.js";
import type { Draft, Lead } from "../types.js";
import { localOnlyWithoutToken, rateLimit } from "./security.js";

/** Campaign, lead-tracker, revenue and cost endpoints for the dashboard (mounted under /api). */
export function createCampaignRouter(cfg: Config, pipeline: Pipeline, campaigns: CampaignManager | null): express.Router {
  const r = express.Router();
  const crm = pipeline.crm;
  const guard = localOnlyWithoutToken(cfg);
  const aiLimit = rateLimit(cfg.aiRateLimitPerMinute, "AI requests");
  const sendLimit = rateLimit(cfg.sendRateLimitPerMinute, "send requests");

  const handle = (fn: (req: Request) => unknown) => async (req: Request, res: Response) => {
    try {
      res.json(await fn(req));
    } catch (err) {
      if (err instanceof SendRejectedError) return void res.status(err.httpStatus).json({ error: err.message, code: err.code });
      if (err instanceof ProviderSendError) return void res.status(502).json({ error: err.message, code: "PROVIDER_ERROR" });
      if (err instanceof z.ZodError) return void res.status(400).json({ error: "invalid request", issues: err.issues.map((i) => ({ path: i.path.join("."), message: i.message })) });
      const e = err as { status?: number; message?: string };
      if (!e.status) console.error("[api]", err);
      res.status(e.status ?? 400).json({ error: e.message ?? "request failed" });
    }
  };
  const leadId = (req: Request) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0 || !crm.getLead(id)) throw Object.assign(new Error("lead not found"), { status: 404 });
    return id;
  };
  const needCampaigns = () => {
    if (!campaigns) throw Object.assign(new Error("Campaigns are not available"), { status: 503 });
    return campaigns;
  };

  // ---------- campaigns ----------

  r.get("/campaigns/options", (_req, res) => {
    res.json({
      industries: INDUSTRY_KEYS.map((k) => ({ key: k, label: INDUSTRIES[k].label })),
      defaults: cfg.campaigns,
      placesConfigured: Boolean(campaigns?.configured),
    });
  });
  r.get("/campaigns", handle(() => crm.listCampaigns().map((c) => ({ ...c, running: campaigns?.isRunning(c.id) ?? false }))));
  const NewCampaign = z.object({
    name: z.string().max(120).optional(),
    centerLabel: z.string().trim().min(2).max(120),
    radiusMiles: z.number().min(1).max(30).optional(),
    areas: z.array(z.string().trim().min(1).max(80)).max(25).optional(),
    industries: z.array(z.enum(INDUSTRY_KEYS)).min(1).max(INDUSTRY_KEYS.length).optional(),
    targetCount: z.number().int().min(1).max(500).optional(),
    maxSearchRequests: z.number().int().min(1).max(1000).optional(),
    maxCostUsd: z.number().min(0.5).max(500).optional(),
    qualifyScore: z.number().int().min(1).max(100).optional(),
    start: z.boolean().optional(),
  });
  r.post(
    "/campaigns",
    guard,
    handle((req) => {
      const m = needCampaigns();
      const body = NewCampaign.parse(req.body ?? {});
      const c = m.create(body);
      return body.start ? m.start(c.id) : c;
    }),
  );
  r.get(
    "/campaigns/:id",
    handle((req) => {
      const c = crm.getCampaign(Number(req.params.id));
      if (!c) throw Object.assign(new Error("campaign not found"), { status: 404 });
      return { ...c, running: campaigns?.isRunning(c.id) ?? false, usage: crm.usageSummary({ campaignId: c.id }) };
    }),
  );
  r.post("/campaigns/:id/run", guard, handle((req) => needCampaigns().start(Number(req.params.id))));
  r.post(
    "/campaigns/:id/stop",
    guard,
    handle((req) => {
      needCampaigns().stop(Number(req.params.id));
      return { stopping: true };
    }),
  );

  // ---------- lead tracker ----------

  const draftStatus = (d: Draft | null) => (!d ? "none" : d.approved ? "approved" : "pending");

  const summarize = (l: Lead) => {
    const comms = crm.communicationsForLead(l.id);
    const sent = coldMessagesSent(comms);
    return {
      id: l.id, businessName: l.businessName, contactName: l.contactName, category: l.category, industry: l.industry, city: l.city,
      phone: l.phone, email: l.email, website: l.website, googleMapsUrl: l.googleMapsUrl, rating: l.rating, reviewCount: l.reviewCount,
      leadScore: l.leadScore ?? l.score, qualification: l.qualification, exclusionReason: l.exclusionReason, status: l.status,
      outreachStatus: outreachStatus(l, comms), previewUrl: l.previewUrl, previewStatus: l.previewStatus, slug: l.slug,
      price: l.price, followUpAt: l.followUpAt, sentAt: sent[0]?.sentAt ?? null, replied: l.replied, sendByHand: l.sendByHand,
      noSolicitation: l.noSolicitation, dealValue: l.dealValue, monthlyValue: l.monthlyValue, distanceMiles: l.distanceMiles,
      topProblems: (l.audit?.findings ?? []).filter((f) => f.kind === "problem").slice(0, 3).map((f) => f.detail),
      draftStatus: draftStatus(crm.latestDraft(l.id)),
    };
  };
  r.get(
    "/tracker",
    handle((req) => {
      const q = req.query as Record<string, string | undefined>;
      let leads = q.campaign ? crm.leadsForCampaign(Number(q.campaign)) : crm.listLeads({ limit: 100_000 });
      if (q.qualification) leads = leads.filter((l) => (q.qualification === "NONE" ? !l.qualification : l.qualification === q.qualification));
      if (q.category) leads = leads.filter((l) => l.category === q.category);
      if (q.city) leads = leads.filter((l) => (l.city ?? "").toLowerCase() === q.city!.toLowerCase());
      if (q.minScore) leads = leads.filter((l) => (l.leadScore ?? l.score ?? 0) >= Number(q.minScore));
      if (q.text) {
        const t = q.text.toLowerCase();
        leads = leads.filter((l) => [l.businessName, l.city, l.email, l.website].some((v) => (v ?? "").toLowerCase().includes(t)));
      }
      let rows = leads.map(summarize);
      if (q.outreach) rows = rows.filter((x) => x.outreachStatus === q.outreach);
      rows.sort((a, b) => (b.leadScore ?? -1) - (a.leadScore ?? -1) || a.id - b.id);
      return rows;
    }),
  );

  r.get("/export/leads.csv", (_req, res) => {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="keystone-leads-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send("﻿" + leadsCsv(crm));
  });

  r.get("/follow-ups", handle(() => pipeline.followUpsDue().map(({ lead, draft }) => ({ lead: summarize(lead), draft }))));

  // ---------- outreach ----------

  r.post("/leads/:id/outreach", guard, aiLimit, handle(async (req) => pipeline.draftOutreach(leadId(req))));

  const FormBody = z.object({
    outcome: z.enum(["SENT", "CAPTCHA", "NO_FORM", "NO_SOLICITATION"]),
    body: z.string().max(5000).optional(),
    formUrl: z.string().url().max(500).optional(),
    screenshotPath: z.string().max(500).optional(),
    note: z.string().max(500).optional(),
  });
  r.post(
    "/leads/:id/form",
    guard,
    sendLimit,
    handle((req) => {
      const id = leadId(req);
      const b = FormBody.parse(req.body ?? {});
      const { lead, communication } = pipeline.recordForm({ leadId: id, ...b });
      return { communicationId: communication?.id ?? null, sendByHand: lead.sendByHand, followUpAt: lead.followUpAt, status: lead.status };
    }),
  );

  r.post(
    "/leads/:id/deal",
    guard,
    handle((req) => {
      const b = z.object({ dealValue: z.number().min(0).max(1_000_000), monthlyValue: z.number().min(0).max(100_000) }).parse(req.body ?? {});
      return summarize(pipeline.closeDeal(leadId(req), b.dealValue, b.monthlyValue));
    }),
  );

  // ---------- revenue + costs ----------

  r.get(
    "/revenue",
    handle(() => {
      const leads = crm.listLeads({ limit: 100_000 });
      const open = leads.filter((l) => l.qualification === "QUALIFIED" && !["lost", "closed", "opted_out", "skipped"].includes(l.status) && !l.doNotContact);
      const won = leads.filter((l) => l.status === "closed");
      const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0));
      const byStage: Record<string, { count: number; value: number; monthly: number }> = {};
      for (const l of open) {
        const s = outreachStatus(l, crm.communicationsForLead(l.id));
        byStage[s] ??= { count: 0, value: 0, monthly: 0 };
        byStage[s].count++;
        byStage[s].value += l.price?.estimate ?? 0;
        byStage[s].monthly += l.price?.monthlyEstimate ?? 0;
      }
      return {
        pipeline: { leads: open.length, projectValue: sum(open.map((l) => l.price?.estimate ?? 0)), monthlyValue: sum(open.map((l) => l.price?.monthlyEstimate ?? 0)), byStage },
        interested: sum(open.filter((l) => ["interested", "booked"].includes(l.status)).map((l) => l.price?.estimate ?? 0)),
        won: { deals: won.length, projectValue: sum(won.map((l) => l.dealValue ?? l.price?.estimate ?? 0)), mrr: sum(won.map((l) => l.monthlyValue ?? 0)) },
      };
    }),
  );

  r.get(
    "/usage",
    handle((req) => {
      const now = new Date();
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
      const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
      const campaignId = req.query.campaign ? Number(req.query.campaign) : undefined;
      return {
        today: crm.usageSummary({ sinceIso: day, campaignId }),
        month: crm.usageSummary({ sinceIso: month, campaignId }),
        allTime: crm.usageSummary({ campaignId }),
        note: "Estimated from list prices (override with PRICE_* in .env); provider free tiers are not subtracted.",
      };
    }),
  );

  return r;
}
