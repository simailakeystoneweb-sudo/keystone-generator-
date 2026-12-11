#!/usr/bin/env node
import { parseArgs } from "node:util";
import { loadConfig, loadDotEnv, type Config } from "./config.js";
import { CRM } from "./crm/db.js";
import { ClaudePersonalizer, createClaudeService } from "./ai/personalize.js";
import type { ClaudeService } from "./ai/claude.js";
import { createEmailSender } from "./services/email/index.js";
import { createSmsSender } from "./services/sms/index.js";
import { importCsv } from "./leads/finder.js";
import { Pipeline } from "./pipeline.js";
import { createApp } from "./web/server.js";
import { CampaignManager } from "./campaigns/manager.js";
import { PlacesClient } from "./campaigns/places.js";
import { claudeCost, loadPriceTable, type PriceTable } from "./campaigns/usage.js";
import { CsvMirror, writeLeadsCsv } from "./campaigns/export.js";
import path from "node:path";
import { PreviewService } from "./previews/builder.js";
import { NetlifyClient } from "./previews/netlify.js";
import { Screenshotter } from "./previews/screenshots.js";

const HELP = `keystone — lead generation & outreach pipeline

Usage: keystone <command> [options]

  find --industry <type> --city <city> [--limit 20]   Find businesses (Google Places)
  import <file.csv>                                   Import leads from CSV
  enrich [--id N]                                     Find contacts + audit websites (all 'new' leads by default)
  draft [--id N]                                      AI-write email + SMS, apply approval rules
  queue                                               Show leads waiting for approval
  approve --id N [--sms-consent]                      Approve a lead's draft
  reject --id N [--reason text]                       Reject a lead's draft
  send [--id N]                                       Send everything approved & due (respecting rules)
  campaign [--city "Eastvale, CA"] [--radius 25] [--areas "Corona,Norco"] [--industries hvac,plumbing] [--target 20] [--max-searches 60] [--max-cost 15]
                                                      Find, filter and score businesses (Google Places, 100-point score)
  run [--industry X --city Y] [--send]                Find, enrich, draft (sends approved messages only with --send)
  stage --id N --to <interested|booked|closed|lost>   Move a lead manually
  leads [--status S]                                  List leads
  preview --id N                                      Build the preview website (data/sites/<slug>) + screenshots
  deploy --id N                                       Deploy it to Netlify as <slug>-preview (noindex) and check it loads
  outreach --id N                                     Draft email, SMS, contact-form note, follow-ups, call script (unapproved)
  follow-ups                                          Leads past their follow-up date with no reply, with follow-up drafts
  form-sent --id N [--url U] [--screenshot path]      Record an approved contact-form submission
  form-blocked --id N --reason captcha|no-form|no-solicitation
                                                      CAPTCHA / no form: "send by hand"; no-solicitation: never contact
  send-follow-up --id N [--channel email|sms]         Send the approved follow-up once it's due (one per business)
  export                                              Write data/leads.csv
  stats                                               Pipeline counts
  serve [--send-every 15]                             Dashboard + webhooks (+ send due messages every N minutes)

Set DRY_RUN=false to actually send. See .env.example for configuration.`;

export interface AppContext {
  cfg: Config;
  crm: CRM;
  pipeline: Pipeline;
  claude: ClaudeService | null;
  campaigns: CampaignManager;
  places: PlacesClient | null;
  prices: PriceTable;
  previews: PreviewService;
  screenshots: Screenshotter;
}

/** Wire everything once. API keys stay in this process; usage of every paid API is recorded with its estimated cost. */
export function build(cfg: Config): AppContext {
  const crm = new CRM(cfg.dbPath);
  const prices = loadPriceTable();
  const svc = createClaudeService(cfg, (u) =>
    crm.recordUsage({
      provider: "ANTHROPIC",
      operation: u.operation,
      inputTokens: u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens,
      outputTokens: u.outputTokens,
      costUsd: claudeCost(prices, u.model, u),
      meta: { model: u.model },
    }),
  );
  const claude = svc.configured ? svc : null;
  const places = cfg.googlePlacesApiKey
    ? new PlacesClient({
        apiKey: cfg.googlePlacesApiKey,
        prices: { textSearch: prices.placesTextSearch, details: prices.placesDetails, photo: prices.placesPhoto },
        onUsage: (e) => crm.recordUsage(e),
      })
    : null;
  const pipeline = new Pipeline({
    cfg,
    crm,
    claude,
    personalizer: claude ? new ClaudePersonalizer(claude) : null,
    email: createEmailSender(cfg),
    sms: createSmsSender(cfg),
    prices,
  });
  const screenshots = new Screenshotter(path.join(cfg.dataDir, "shots"), cfg.chromiumPath || undefined);
  const netlify = cfg.netlifyAuthToken
    ? new NetlifyClient({ token: cfg.netlifyAuthToken, onRequest: (op) => crm.recordUsage({ provider: "NETLIFY", operation: op, costUsd: 0 }) })
    : null;
  const previews = new PreviewService({ crm, cfg, claude, places, netlify, screenshots });
  const campaigns = new CampaignManager(crm, cfg, places, { screenshotSite: (lead) => previews.screenshotOldSite(lead) });
  return { cfg, crm, pipeline, claude, campaigns, places, prices, previews, screenshots };
}

async function main() {
  loadDotEnv();
  const cfg = loadConfig();
  const [cmd, ...rest] = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      id: { type: "string" },
      industry: { type: "string" },
      city: { type: "string" },
      limit: { type: "string" },
      status: { type: "string" },
      to: { type: "string" },
      reason: { type: "string" },
      note: { type: "string" },
      "sms-consent": { type: "boolean" },
      "no-send": { type: "boolean" },
      send: { type: "boolean" },
      "send-every": { type: "string" },
      radius: { type: "string" },
      areas: { type: "string" },
      industries: { type: "string" },
      target: { type: "string" },
      "max-searches": { type: "string" },
      "max-cost": { type: "string" },
      name: { type: "string" },
      url: { type: "string" },
      channel: { type: "string" },
      screenshot: { type: "string" },
    },
  });
  if (!cmd || cmd === "help" || cmd === "--help") return console.log(HELP);

  const ctx = build(cfg);
  const { pipeline: p, claude } = ctx;
  const id = values.id ? Number(values.id) : undefined;
  const print = (x: unknown) => console.log(typeof x === "string" ? x : JSON.stringify(x, null, 2));

  switch (cmd) {
    case "find": {
      if (!values.industry || !values.city) throw new Error("--industry and --city are required");
      const r = await p.findLeads({ industry: values.industry, city: values.city, limit: Number(values.limit ?? 20) });
      print(`Found ${r.found} businesses, ${r.created.length} new leads.`);
      break;
    }
    case "import": {
      if (!positionals[0]) throw new Error("usage: keystone import <file.csv>");
      print(`Imported ${p.importRows(importCsv(positionals[0])).length} new leads.`);
      break;
    }
    case "enrich": {
      const ids = id ? [id] : p.crm.listLeads({ status: "new", limit: 10_000 }).map((l) => l.id);
      for (const i of ids) {
        const l = await p.enrich(i);
        print(`#${l.id} ${l.businessName}: score ${l.score}, email ${l.email ?? "—"}, contact ${l.contactName ?? "—"}, ${l.audit?.findings.length ?? 0} findings`);
      }
      break;
    }
    case "draft": {
      const ids = id ? [id] : p.crm.listLeads({ status: "enriched", limit: 10_000 }).map((l) => l.id);
      for (const i of ids) {
        const { lead, decision } = await p.draft(i);
        print(`#${lead.id} ${lead.businessName}: ${decision.action} (${decision.reasons.join("; ")})`);
      }
      break;
    }
    case "queue": {
      for (const l of p.crm.listLeads({ status: "pending_approval" })) {
        const d = p.crm.latestDraft(l.id);
        print(`\n#${l.id} ${l.businessName} <${l.email ?? "no email"}> ${l.phone ?? ""} score=${l.score}\nSubject: ${d?.emailSubject}\n${d?.emailBody}\nSMS: ${d?.smsBody}`);
      }
      break;
    }
    case "approve":
      if (!id) throw new Error("--id is required");
      print(`#${id} → ${p.approve(id, { smsConsent: values["sms-consent"] }, "cli").status}`);
      break;
    case "reject":
      if (!id) throw new Error("--id is required");
      print(`#${id} → ${p.reject(id, values.reason ?? "rejected", "cli").status}`);
      break;
    case "send-follow-up": {
      if (!id) throw new Error("--id is required");
      const channel = values.channel === "sms" ? "sms" : "email";
      const r = await p.sendFollowUp(id, channel);
      print(r.dryRun ? `Dry run: follow-up ${channel} recorded, not delivered.` : r.duplicate ? "Already sent." : `Follow-up ${channel} sent to ${r.communication.recipient}.`);
      break;
    }
    case "send": {
      if (id) print({ email: (await p.trySend(id, "email")) ?? "sent", sms: (await p.trySend(id, "sms")) ?? "sent" });
      else print(await p.sendDue());
      break;
    }
    case "run":
      print(
        await p.runAll({
          query: values.industry && values.city ? { industry: values.industry, city: values.city, limit: Number(values.limit ?? 20) } : undefined,
          // Sending is opt-in: only approved messages, and only with --send.
          send: values.send === true && !values["no-send"],
        }),
      );
      break;
    case "stage":
      if (!id || !values.to) throw new Error("--id and --to are required");
      print(`#${id} → ${p.markStage(id, values.to as never, values.note).status}`);
      break;
    case "leads":
      for (const l of p.crm.listLeads({ status: values.status as never })) {
        print(`#${l.id}\t${l.status}\t${l.score ?? "-"}\t${l.businessName}\t${l.email ?? ""}\t${l.phone ?? ""}`);
      }
      break;
    case "campaign": {
      if (!ctx.campaigns.configured) throw new Error("GOOGLE_PLACES_API_KEY is not set in .env");
      const list = (v?: string) => (v ? v.split(",").map((x) => x.trim()).filter(Boolean) : undefined);
      const c = ctx.campaigns.create({
        name: values.name,
        centerLabel: values.city ?? ctx.cfg.campaigns.center,
        radiusMiles: values.radius ? Number(values.radius) : undefined,
        areas: list(values.areas) ?? (values.city ? [] : ctx.cfg.campaigns.areas),
        industries: list(values.industries),
        targetCount: values.target ? Number(values.target) : undefined,
        maxSearchRequests: values["max-searches"] ? Number(values["max-searches"]) : undefined,
        maxCostUsd: values["max-cost"] ? Number(values["max-cost"]) : undefined,
      });
      print(`Campaign #${c.id} "${c.name}": up to ${c.maxSearchRequests} searches / $${c.maxCostUsd} budget, target ${c.targetCount} qualified (score >= ${c.qualifyScore})`);
      const done = await ctx.campaigns.runNow(c.id);
      for (const line of done.stats.log) print(line);
      print("Qualified leads:");
      for (const l of ctx.crm.leadsForCampaign(c.id).filter((x) => x.qualification === "QUALIFIED")) {
        print([`#${l.id}`, `${l.leadScore}/100`, l.businessName, l.city ?? "", l.website ?? "no site", l.price ? `$${l.price.low}-${l.price.high}` : ""].join("\t"));
      }
      print(`Estimated API cost: $${done.stats.costUsd.toFixed(2)}`);
      break;
    }
    case "preview": {
      if (!id) throw new Error("--id is required");
      const { dir, lead } = await ctx.previews.build(id);
      print(`Preview for ${lead.businessName}: ${dir}/index.html`);
      if (lead.shots?.previewMobile) print(`Screenshots: ${lead.shots.previewDesktop}, ${lead.shots.previewMobile}`);
      break;
    }
    case "deploy": {
      if (!id) throw new Error("--id is required");
      const { url } = await ctx.previews.deploy(id);
      print(`Live (noindex): ${url}`);
      break;
    }
    case "outreach": {
      if (!id) throw new Error("--id is required");
      const d = await p.draftOutreach(id);
      print(`Draft #${d.id} (NOT approved, nothing sent)\n\n--- Email: ${d.emailSubject}\n${d.emailBody}\n\n--- Contact form\n${d.formBody}\n\n--- SMS\n${d.smsBody}\n\n--- Follow-up email: ${d.followUpEmailSubject}\n${d.followUpEmailBody}\n\n--- Follow-up SMS\n${d.followUpSmsBody}\n\n--- Call script\n${d.callScript}`);
      break;
    }
    case "follow-ups": {
      const due = p.followUpsDue();
      if (!due.length) print("No follow-ups due.");
      for (const { lead, draft } of due) {
        print(`\n#${lead.id} ${lead.businessName} — follow-up due ${lead.followUpAt?.slice(0, 10)}\nEmail: ${draft?.followUpEmailSubject ?? "(no draft)"}\n${draft?.followUpEmailBody ?? ""}\nSMS: ${draft?.followUpSmsBody ?? ""}`);
      }
      break;
    }
    case "form-sent": {
      if (!id) throw new Error("--id is required");
      const draft = ctx.crm.latestDraft(id);
      const r = p.recordForm({ leadId: id, outcome: "SENT", body: draft?.formBody, formUrl: values.url, screenshotPath: values.screenshot });
      print(`Recorded contact-form send for #${id}; follow-up due ${r.lead.followUpAt?.slice(0, 10) ?? "n/a"}`);
      break;
    }
    case "form-blocked": {
      if (!id) throw new Error("--id is required");
      const outcome = values.reason === "captcha" ? "CAPTCHA" : values.reason === "no-solicitation" ? "NO_SOLICITATION" : "NO_FORM";
      p.recordForm({ leadId: id, outcome, formUrl: values.url, note: values.note });
      print(outcome === "NO_SOLICITATION" ? `#${id} marked "no solicitation": skipped, never contacted` : `#${id} marked "send by hand" (${outcome === "CAPTCHA" ? "CAPTCHA" : "no contact form"})`);
      break;
    }
    case "export": {
      print(`Wrote ${writeLeadsCsv(ctx.crm, cfg.dataDir)}`);
      break;
    }
    case "stats":
      print(p.crm.stats());
      break;
    case "serve": {
      const localOnly = ["127.0.0.1", "localhost", "::1"].includes(cfg.host);
      if (!localOnly && !cfg.dashboardToken) throw new Error(`HOST=${cfg.host} exposes the dashboard to your network; set DASHBOARD_TOKEN first.`);
      const mirror = new CsvMirror(ctx.crm, cfg.dataDir);
      mirror.sync(true);
      mirror.start();
      const app = createApp(cfg, p, claude, ctx.campaigns, ctx.previews);
      app.listen(cfg.port, cfg.host, () => {
        print(`Dashboard: http://localhost:${cfg.port} (listening on ${cfg.host})  (public: ${cfg.publicBaseUrl})${cfg.dryRun ? "  [DRY RUN]" : ""}`);
        print(claude ? `Claude: ${cfg.anthropicModel}` : "Claude: not configured (set ANTHROPIC_API_KEY) — AI buttons will be disabled.");
        if (!cfg.dryRun && !cfg.appSecretConfigured) print("Warning: APP_SECRET is not set (or too short) — live email is disabled until it is. Generate one with: openssl rand -hex 32");
        if (!cfg.dryRun && !cfg.sender.physicalAddress) print("Warning: SENDER_PHYSICAL_ADDRESS is empty — live email is disabled until it is set (CAN-SPAM).");
        if (!cfg.dashboardToken) print("Warning: DASHBOARD_TOKEN is not set — the API is unauthenticated. Don't expose this port publicly.");
      });
      const every = Number(values["send-every"] ?? 0);
      if (every > 0) {
        let running = false;
        setInterval(async () => {
          if (running) return;
          running = true;
          try {
            const r = await p.sendDue();
            if (r.sent.length) print(`[scheduler] sent ${r.sent.length} message(s)`);
          } catch (e) {
            console.error("[scheduler]", e);
          } finally {
            running = false;
          }
        }, every * 60_000);
      }
      return; // keep process alive
    }
    default:
      console.log(HELP);
      process.exitCode = 1;
  }
  new CsvMirror(ctx.crm, cfg.dataDir).sync(true); // keep data/leads.csv current after every command
  await ctx.screenshots.close();
  p.crm.close();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
