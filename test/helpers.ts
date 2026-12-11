import { loadConfig, type Config } from "../src/config.js";
import { CRM } from "../src/crm/db.js";
import type { Personalizer, Outreach, ReplyClassification } from "../src/ai/personalize.js";
import type { ClaudeService } from "../src/ai/claude.js";
import type { EmailMessage, EmailSender, SendResult } from "../src/channels/email.js";
import type { SmsMessage, SmsSender } from "../src/channels/sms.js";
import { Pipeline } from "../src/pipeline.js";
import type { Fetch } from "../src/leads/finder.js";
import type { Lead } from "../src/types.js";

export function testConfig(over: Partial<Config["rules"]> = {}): Config {
  const cfg = loadConfig();
  cfg.dbPath = ":memory:";
  cfg.dryRun = true;
  cfg.appSecret = "test-secret-0123456789abcdef-test";
  cfg.appSecretConfigured = true;
  cfg.sender.physicalAddress = "123 Main St, Eastvale, CA 91752";
  cfg.publicBaseUrl = "https://crm.example.test";
  cfg.googlePlacesApiKey = "test-key";
  cfg.hunterApiKey = "";
  cfg.dashboardToken = "";
  cfg.emailFrom = '"Keystone Web Agency" <hello@keystone.test>';
  cfg.outreachFromEmail = "hello@keystone.test";
  cfg.twilioPhoneNumber = "+15125550000";
  cfg.twilioAuthToken = "test-twilio-token";
  cfg.twilioValidateSignature = true;
  cfg.resendWebhookSecret = "whsec_" + Buffer.from("test-resend-secret").toString("base64");
  cfg.smsQuietHoursStart = 21;
  cfg.smsQuietHoursEnd = 8;
  cfg.sendRateLimitPerMinute = 1000;
  cfg.rules = {
    ...cfg.rules,
    approvalMode: "auto",
    autoApproveMinScore: 50,
    minScore: 20,
    sendWindowStart: 0,
    sendWindowEnd: 24,
    sendOnWeekends: true,
    timezone: "UTC",
    smsRequireConsent: true,
    smsDelayDays: 2,
    dailyEmailLimit: 100,
    dailySmsLimit: 100,
    blockedDomains: [],
    blockedIndustries: [],
    ...over,
  };
  return cfg;
}

export class FakePersonalizer implements Personalizer {
  drafts = 0;
  nextClass: ReplyClassification["classification"] = "INTERESTED";
  async draft(lead: Lead): Promise<Outreach> {
    this.drafts++;
    return {
      emailSubject: `quick note about ${lead.businessName}'s website`,
      emailBody: `Hi ${lead.contactName ?? "there"},\n\nYour site doesn't load well on phones.\n\nAlex`,
      smsBody: `Hi, Alex from Keystone Web Agency here — noticed ${lead.businessName}'s site isn't mobile friendly. Open to a quick call?`,
      reasoning: "led with mobile",
    };
  }
  async classifyReply(): Promise<ReplyClassification> {
    return { classification: this.nextClass, sentiment: "POSITIVE", recommendedAction: `fake ${this.nextClass}`, shouldPauseSequence: true };
  }
}

export const OLD_SITE = `<html><head><title>Joe's</title></head><body>
<table width="600"><tr><td><font>Welcome to Joe's Plumbing</font></td></tr></table>
<p>Call us at 555-1234. Email joe@joesplumbing.com</p>
<p>Owner: Joe Smith</p>
<a href="/contact-us">Contact</a>
<p>&copy; 2016 Joe's Plumbing</p></body></html>`;

export const MODERN_SITE = `<html><head><title>Bright Smiles Dental — Family Dentist in Austin</title>
<meta name="viewport" content="width=device-width"><meta name="description" content="Family dentistry">
<script type="application/ld+json">{"@type":"Dentist","founder":{"@type":"Person","name":"Dr Maria Lopez"}}</script>
<script async src="https://www.googletagmanager.com/gtag/js"></script></head>
<body><h1>Bright Smiles</h1><form></form><a href="tel:+15125550100">Call</a><a href="https://calendly.com/x">Book online</a>
<p>Read our reviews</p><a href="https://facebook.com/bs">fb</a><p>&copy; ${new Date().getFullYear()}</p></body></html>`;

/** A fetch stub routing by URL. */
export function fakeFetch(routes: Record<string, { status?: number; body: unknown; json?: boolean }>): Fetch & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push(`${init?.method ?? "GET"} ${url}`);
    const key = Object.keys(routes).find((k) => url.startsWith(k));
    if (!key) throw new Error(`fetch: no route for ${url}`);
    const r = routes[key];
    const body = typeof r.body === "string" ? r.body : JSON.stringify(r.body);
    const res = new Response(body, { status: r.status ?? 200, headers: { "content-type": r.json === false || typeof r.body === "string" ? "text/html" : "application/json" } });
    Object.defineProperty(res, "url", { value: url });
    return res;
  }) as Fetch & { calls: string[] };
  fn.calls = calls;
  return fn;
}

export function makePipeline(cfg = testConfig(), fetchImpl?: Fetch, now?: () => Date, claude: ClaudeService | null = null) {
  const crm = new CRM(":memory:");
  const personalizer = new FakePersonalizer();
  const email = new RecordingEmailSender();
  const sms = new RecordingSmsSender();
  const pipeline = new Pipeline({ cfg, crm, personalizer, email, sms, fetchImpl, now, claude });
  return { cfg, crm, personalizer, email, sms, pipeline };
}

let fakeIds = 0;

/** Stands in for the live Resend transport: records what would be delivered. */
export class RecordingEmailSender implements EmailSender {
  readonly provider = "RESEND" as const;
  readonly sent: EmailMessage[] = [];
  async send(msg: EmailMessage): Promise<SendResult> {
    this.sent.push(msg);
    return { provider: this.provider, providerMessageId: `re_test_${++fakeIds}` };
  }
}

/** Stands in for the live Twilio transport: records what would be delivered. */
export class RecordingSmsSender implements SmsSender {
  readonly provider = "TWILIO" as const;
  readonly sent: SmsMessage[] = [];
  async send(msg: SmsMessage): Promise<SendResult> {
    this.sent.push(msg);
    return { provider: this.provider, providerMessageId: `SMtest${++fakeIds}` };
  }
}
