# Keystone Lead Generator

Finds independent local businesses with weak websites, scores them out of 100, builds each one a free preview of a better website, drafts honest outreach with Claude, and tracks every lead from first message to closed deal. Nothing is sent without your approval.

```
Campaign (city + radius + industries) ──► Google Places search
        │   skip: franchises, chains, closed, out of area, strong websites, "no solicitation"
        ▼
Audit website + find public contact info ──► 100-point lead score ──► recommended price
        │   (qualified at 70+)
        ▼
Preview website (Claude) ──► you check it ──► deploy to Netlify as <business>-preview (noindex)
        │
        ▼
Outreach package (Claude): email · text · contact-form note · follow-up email/text · call points
        │
        ▼
YOU APPROVE ──► Email (Resend) · Text (Twilio) · contact form (by you / Claude Code, never past a CAPTCHA)
        │
        ▼
CRM: Contacted → Replied → Interested → Booked → Closed   (+ one follow-up after 6 days, opt-outs, revenue)
```

## Run it on your computer

You need Node.js 22.5 or newer (`node -v`) and git.

```bash
git clone https://github.com/simailakeystoneweb-sudo/keystone-generator-.git
cd keystone-generator-
npm install
npx playwright install chromium      # browser for website screenshots
cp .env.example .env                 # then open .env and fill in your keys
npm run serve                        # dashboard at http://localhost:3000
```

`DRY_RUN=true` is the default: emails and texts are recorded but not delivered, so you can try everything safely.

### Keys and settings (`.env`)

`.env` is in `.gitignore` and is never committed. Keep every key there, not in code, chat or your shell profile. (If `ANTHROPIC_API_KEY` is exported in your shell, Claude Code will bill that key instead of your Claude subscription.)

| What | Variables | Needed for |
|---|---|---|
| Google Places | `GOOGLE_PLACES_API_KEY` | finding businesses (enable "Places API (New)" in Google Cloud) |
| Claude | `ANTHROPIC_API_KEY` | lead analysis, preview sites, outreach drafts, reply classification |
| Netlify | `NETLIFY_AUTH_TOKEN` | publishing previews (Netlify → User settings → Applications → Personal access tokens) |
| You | `SENDER_NAME`, `SENDER_TITLE`, `SENDER_COMPANY`, `SENDER_WEBSITE`, `SENDER_PHONE`, `SENDER_PHYSICAL_ADDRESS` | signing messages and previews; the postal address is required by law in commercial email |
| Email | `RESEND_API_KEY`, `OUTREACH_FROM_EMAIL`, `OUTREACH_FROM_NAME`, `EMAIL_REPLY_TO`, `APP_SECRET` | sending email. The from address must be on a domain you verified in Resend (not @gmail.com); put your Gmail in `EMAIL_REPLY_TO` so replies reach you |
| Texts | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` | sending texts (see Compliance: texts need consent) |
| Campaign defaults | `CAMPAIGN_CENTER`, `CAMPAIGN_AREAS`, `CAMPAIGN_RADIUS_MILES`, `CAMPAIGN_TARGET`, `QUALIFY_SCORE`, `CAMPAIGN_MAX_COST_USD` | pre-filled to Eastvale, CA, 25 miles, 20 leads, score 70 |

Generate `APP_SECRET` (and `DASHBOARD_TOKEN`, if you'll ever expose the dashboard) with `openssl rand -hex 32`.

### Your data is saved in `data/`

| Path | What's in it |
|---|---|
| `data/keystone.db` | every lead, score, draft, message sent or received, opt-out, campaign, deal and API cost (SQLite) |
| `data/leads.csv` | a spreadsheet copy of the lead tracker, rewritten automatically after every change |
| `data/sites/<business>/` | each preview website (`index.html`, images, Netlify `_headers`) |
| `data/shots/` | desktop and phone screenshots: current site, preview, live preview, contact-form confirmations |

It persists between sessions and restarts, and it's gitignored so it never reaches GitHub. Back it up by copying the folder while the server is stopped (for example to an external drive). Don't keep it inside a live-syncing folder such as iCloud Drive or Dropbox; syncing an open SQLite database can corrupt it.

## Daily workflow (dashboard)

1. **Campaigns** tab: check the centre city, radius, nearby cities and industries, then **Launch campaign**. It searches Google, skips businesses you already have (across every campaign), excludes franchises, chains and strong websites, audits the rest and scores them. Each campaign stops at its target, search limit or budget cap.
2. **Leads** tab: filter by campaign, industry, city, score or status. Open a lead to see its score breakdown, recommended price, website problems and Google listing.
3. On a lead, **Build preview**, check it in the embedded view and screenshots, then **Deploy to Netlify…**. Previews carry an "Unofficial concept preview created by Keystone Web Agency" banner, a footer credit, and `noindex, nofollow`, and use only facts from the business's own site and Google listing.
4. **Write outreach** drafts the email, text, contact-form note, follow-ups and call points, all linking to the live preview. Edit anything, then **Approve messages** (or approve from the **Approvals** tab, which shows every message in full).
5. Send with **Send Email…** / **Send Text…** (each shows the exact message and asks you to confirm), or submit the contact-form note on their website and click **Record as submitted**. If the form has a CAPTCHA, click **Form has a CAPTCHA** and send it by hand.
6. **Follow-ups** lists businesses that haven't replied 6 days after the first message. Each business gets one first message and at most one follow-up, across email, text and forms combined.
7. Replies, STOP texts and unsubscribes update leads automatically (once webhooks are connected; see Going live). Mark leads interested, contacted, booked, closed (with the price and monthly fee) or rejected. **Revenue** and **API costs** show the totals. **Export CSV** downloads everything.

## Working with Claude Code

`CLAUDE.md` is the playbook Claude Code follows in this folder: your outreach rules, the step-by-step process, and how to submit contact forms with the Playwright MCP server (never past a CAPTCHA, and only after you approve the message and the filled-in form). Start it from this folder:

```bash
claude mcp add playwright npx @playwright/mcp@latest   # once
claude
```

Then ask, for example, "run a campaign for HVAC and plumbing around Eastvale" or "build previews for the top 5 qualified leads".

## Going live

Leave `DRY_RUN=true` until all of these are done:

- `SENDER_PHYSICAL_ADDRESS`, `APP_SECRET` and `OUTREACH_FROM_EMAIL` are set, and the sending domain is verified in Resend with SPF, DKIM and DMARC.
- Webhooks can reach your computer. Run a tunnel (for example `cloudflared tunnel --url http://localhost:3000`), set `PUBLIC_BASE_URL` to its https URL, and point Resend and Twilio at the webhook URLs below. The dashboard API still only answers on localhost unless you set `DASHBOARD_TOKEN`.
- Your Twilio number is registered for A2P 10DLC, and you only text leads with recorded consent.
- You've read `audit/SUMMARY.md` (security and integration audit of the Claude, Resend and Twilio code; all findings fixed and covered by tests).

Then set `DRY_RUN=false` and restart. Approval mode stays manual (`APPROVAL_MODE=manual`); don't switch it to `auto` if you want to approve every message.

## Costs

Each campaign shows its estimated spend, and the **API costs** tab breaks it down by provider. Defaults use list prices: Google Places text search $0.035, place details $0.025, photo $0.007; Claude per token; Twilio about $0.011 per text segment. Override them with `PRICE_*` variables in `.env`. Free tiers aren't subtracted. By default a campaign stops at 60 searches (about $2) or a $15 budget, whichever comes first. Businesses you already have are skipped before any paid lookup, and place details are fetched only for leads that could still qualify.

## Command line

Everything in the dashboard is also available from the terminal (`npm run dev -- <command>`):

```
campaign [--city "Eastvale, CA"] [--radius 25] [--areas "Corona,Norco"] [--industries hvac,plumbing] [--target 20] [--max-cost 15]
leads [--status S]                     list leads
preview --id N                         build the preview site + screenshots
deploy --id N                          publish it to Netlify as <slug>-preview and check it loads
outreach --id N                        draft the outreach package (unapproved)
queue / approve --id N / reject --id N review drafts
send --id N                            send that lead's approved email + text (respects every rule)
form-sent --id N [--url U] [--screenshot path]   record an approved contact-form submission
form-blocked --id N --reason captcha|no-form     mark "send by hand"
form-blocked --id N --reason no-solicitation     never contact this business
follow-ups                             businesses due their one follow-up
send-follow-up --id N [--channel email|sms]      send the approved follow-up once it's due
stage --id N --to interested|booked|closed|lost
export                                 rewrite data/leads.csv
stats                                  pipeline counts
serve                                  dashboard + webhooks
```

## How leads are scored

| Part | Points | Based on |
|---|---|---|
| Website improvement | 30 | the audit: no website, not mobile-friendly, scrolls sideways on phones, slow, no HTTPS, broken images, missing title/description, no click-to-call or booking, outdated copyright, and more |
| Purchasing ability | 20 | typical job size in the trade, plus business size (number of Google reviews) |
| Activity and reputation | 20 | Google rating, number of reviews, how recent the latest review is |
| Contact information | 15 | public phone (5), email (5), contact form (3), owner's name (2) |
| Recurring maintenance | 15 | how much the trade needs ongoing updates, how much work the site needs, how active the business is |

Leads at `QUALIFY_SCORE` (70) or above are qualified. The recommended price follows your tiers (Basic $500–750, Professional $750–1,200, Advanced $1,200–2,000+, plus $50–150/month), one tier higher for businesses with 100+ reviews or 6+ services. Contact details are only ever what the business publishes; missing ones stay blank.

| Stage | Code |
|---|---|
| Campaigns, dedupe, exclusions | `src/campaigns/runner.ts`, `franchise.ts`, `places.ts` |
| Scoring and price | `src/campaigns/scoring.ts` |
| Website audit and contact finding | `src/leads/audit.ts`, `src/leads/enrich.ts` |
| Preview sites, sanitizer, Netlify, screenshots | `src/previews/` |
| Outreach rules (one message + one follow-up, forms, statuses) | `src/services/outreach.ts` |
| Email, texts, replies, delivery updates | `src/services/` |
| CRM (SQLite) | `src/crm/db.ts` |
| Dashboard and API | `src/web/` |

## Claude service

All Claude calls go through `src/ai/claude.ts` (`ClaudeService`), which runs **only on the server**. It reads `ANTHROPIC_API_KEY` from the environment. The browser never sees the key and never calls Anthropic: the dashboard posts to this server's `/api/ai/*` routes, and they return only the generated JSON.

| Function | Returns |
|---|---|
| `analyzeLead({ businessName, website, industry, city, description, knownWebsiteIssues, notes })` | `{ leadScore, websiteScore, quality: LOW\|MEDIUM\|HIGH, summary, painPoints[], recommendedOffer, recommendedChannel: EMAIL\|SMS\|BOTH, reasonForContacting }` |
| `generateColdEmail({ lead, analysis? })` | `{ subject, body }`, written as Keystone Web Agency (professional, friendly, confident, short, personalized, not spammy) |
| `generateColdSMS({ lead, analysis? })` | `{ message }` (casual, professional, human, short) |
| `generateFollowUp({ lead, analysis?, channel: EMAIL\|SMS, followUpNumber?, previousMessages?, daysSinceLastMessage? })` | `{ channel: "EMAIL", subject, body }` or `{ channel: "SMS", message }` |
| `classifyReply({ replyText, channel?, businessName?, originalMessage? })` | `{ classification, sentiment, recommendedAction, shouldPauseSequence }` |
| `generateOutreachPackage({ lead, previewUrl, topProblems, specifics, sender })` | `{ email, sms, contactForm, followUpEmail, followUpSms, callScript }`: says who is writing and why, one real detail about the business, the preview link on its own line |
| `generateWebsitePreview(facts)` | `{ html }` (streamed): a single-page site from verified facts only, then sanitized server-side (no scripts, forms or external requests; banner, credit and noindex added) |

Reply classifications are `INTERESTED`, `MEETING_BOOKED`, `QUESTION`, `NOT_INTERESTED`, `UNSUBSCRIBE`, `WRONG_PERSON`, `OUT_OF_OFFICE` and `OTHER`. Sentiment is `POSITIVE`, `NEUTRAL` or `NEGATIVE`. `shouldPauseSequence` is always true for a real human reply; only out-of-office auto-replies keep the sequence running.

Every request uses `claude-opus-5-5` (override with `ANTHROPIC_MODEL`) with adaptive thinking, structured JSON output validated with Zod, and the server-side refusal fallback. Scraped and user-supplied text is marked as untrusted in the prompts.

### Endpoints

All are `POST`, require `Authorization: Bearer $DASHBOARD_TOKEN`, are rate limited (`AI_RATE_LIMIT_PER_MINUTE`), and **never send email or SMS**. If `DASHBOARD_TOKEN` isn't set, the AI routes only accept requests from localhost.

| Endpoint | Body | Saves |
|---|---|---|
| `/api/ai/analyze-lead` | `analyzeLead` input | nothing (stateless) |
| `/api/ai/generate-cold-email` | `{ lead, analysis? }` | nothing |
| `/api/ai/generate-cold-sms` | `{ lead, analysis? }` | nothing |
| `/api/ai/generate-follow-up` | `generateFollowUp` input | nothing |
| `/api/ai/classify-reply` | `classifyReply` input | nothing |
| `/api/ai/leads/:id/analyze` | `{ description?, notes?, knownWebsiteIssues? }` | analysis + score on the lead |
| `/api/ai/leads/:id/email` | — | a new **unapproved** draft |
| `/api/ai/leads/:id/sms` | — | a new **unapproved** draft |
| `/api/ai/leads/:id/follow-up` | `{ channel }` | nothing (returned for review) |
| `/api/ai/leads/:id/classify-reply` | `{ replyText, channel? }` | the reply + CRM stage |
| `GET /api/ai/status` | — | — (reports whether Claude is configured) |

Errors come back as `400` (invalid input, with the issues listed), `404` (unknown lead), `429` (rate limited), `502` (Claude failed or declined) or `503` (`ANTHROPIC_API_KEY` not set). Provider error details are logged on the server, not returned to the browser.

Generated copy is saved as a new unapproved draft, and sending requires the latest draft to be approved. So generating new copy also holds anything that was approved earlier, until a person approves it again.

### Lead Details page

`/leads/:id` (click any lead on the dashboard) shows the lead, its website audit and editable context (description, known issues, notes), plus **Analyze Lead**, **Generate Email** and **Generate SMS** buttons. Each button shows a spinner and a busy label while it runs. The page also has follow-up generation, reply classification, an editable email/SMS draft with word and SMS-segment counters, contact preferences, the last reply's classification, and the communications log.

The AI buttons never send anything. Messages only go out through **Send Email…** and **Send Text…**, each of which opens a confirmation modal first (see below).

## Sending email (Resend)

`sendLeadEmail({ leadId, email, subject, body, campaignId? })` in `src/services/email/resend.ts`:

1. Loads the lead from the database.
2. Confirms it has an email address, and that `email` is that address (the API can't be used to email anyone else).
3. Confirms `email_opt_out` is false.
4. Confirms `do_not_contact` is false, and that the address isn't suppressed (bounced, complained or unsubscribed).

If any check fails the send is rejected (`SendRejectedError` with a code such as `EMAIL_OPT_OUT`) and nothing is sent. On success it records a `communications` row (`direction = OUTBOUND`, `channel = EMAIL`, `provider = RESEND`, `provider_message_id`, `subject`, `body`, `sent_at`). It then updates the lead: `email_status = SENT`, `last_contacted_at = now`, and the status becomes contacted (`sent`) if the lead hadn't been contacted yet. Leads already further along (replied, interested…) keep their stage. If Resend rejects the email, a `FAILED` communication is recorded and the lead is unchanged.

Setup: `RESEND_API_KEY`, `OUTREACH_FROM_EMAIL` (on a domain verified in Resend) and `OUTREACH_FROM_NAME` (default `Keystone Web Agency`). Add a Resend webhook pointing at `/webhooks/resend` and set `RESEND_WEBHOOK_SECRET`; delivered, bounced and complained events then update `email_status`.

## Sending SMS (Twilio)

`sendLeadSMS({ leadId, phone, message, campaignId? })` in `src/services/sms/twilio.ts`:

1. Loads the lead.
2. Confirms the phone number is valid (strict E.164, NANP rules for +1) and is the lead's own number.
3. Confirms `sms_opt_out` is false.
4. Confirms `do_not_contact` is false and the number isn't suppressed. Consent is also required (`SMS_REQUIRE_CONSENT`, default on), and nothing is sent during quiet hours (`SMS_QUIET_HOURS_START`/`END`, default 9pm–8am in `TIMEZONE`).

If any check fails the send is rejected and nothing is sent. On success it records `OUTBOUND / SMS / TWILIO` with `provider_message_id`, `body` and `sent_at`. It then sets `sms_status = SENT` and `last_contacted_at = now`, and moves the status to contacted when appropriate. If Twilio answers with error 21610 (the number replied STOP), the lead is marked SMS opt-out.

Setup: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`. In the Twilio console, set the number's **A message comes in** webhook to `POST https://<PUBLIC_BASE_URL>/api/webhooks/twilio/incoming`.

### Incoming texts — `POST /api/webhooks/twilio/incoming`

1. Verifies `X-Twilio-Signature` with the Twilio SDK and rejects anything unsigned or forged.
2. Reads `From`, `To` and `Body`, and normalizes the phone number.
3. Finds the lead.
4. Records an `INBOUND` communication. Twilio retries are de-duplicated by `MessageSid`.
5. Marks `replied = true` and pauses the sequence (`sequence_paused = true`), so no automated follow-ups go out.
6. If the whole message is an opt-out keyword (`STOP`, `STOPALL`, `UNSUBSCRIBE`, `CANCEL`, `END`, `QUIT`, plus `OPTOUT` and `REVOKE`; case, spaces and punctuation are ignored), sets `sms_opt_out = true` and revokes SMS consent. No future SMS can be sent. Otherwise the reply is classified by Claude in the background, and the classification is stored on the communication and the lead.

The webhook responds right away with empty TwiML. It never sends an auto-reply: Twilio Advanced Opt-Out sends the STOP/HELP/START confirmations itself. A STOP from a number that isn't a lead yet is added to the suppression list, so a later import can't text it. Phrases like "please stop texting me", or a Claude `UNSUBSCRIBE` classification, opt the lead out of both email and SMS.

**Opt-outs are permanent.** Texting `START` re-enables delivery at Twilio, but our `sms_opt_out` stays set until someone clears it on the Lead Details page (which asks for confirmation and logs who changed what). Re-imports, enrichment and approvals never clear an opt-out, and SMS consent can't be recorded while a lead is opted out.

### Confirmation modals

**Send Email…** shows the recipient, from address, subject and email body, including the footer that will be added. **Send Text…** shows the phone number and the message with its opt-out line and segment count. Each modal has **Cancel** and **Send Email** / **Send Text**. The modal checks contactability first: if the lead can't be contacted, it says why and the send button stays disabled. Each confirmation carries an idempotency key, so a double click or a retried request sends only once. Success and failure are shown as toasts. With `DRY_RUN=true` the modal says so, and the message is recorded with provider `DRY_RUN` but not delivered.

| Endpoint | Body |
|---|---|
| `GET /api/leads/:id/send-preview` | — (what the modals show, and whether each channel can be used) |
| `POST /api/leads/:id/email/send` | `{ email, subject, body, campaignId?, idempotencyKey? }` |
| `POST /api/leads/:id/sms/send` | `{ phone, message, campaignId?, idempotencyKey? }` |
| `PATCH /api/leads/:id/contact-preferences` | `{ emailOptOut?, smsOptOut?, doNotContact?, smsConsent?, sequencePaused? }` |

These routes require `DASHBOARD_TOKEN` (or a localhost request if it isn't set) and are rate limited (`SEND_RATE_LIMIT_PER_MINUTE`). Rejections return `422` with a `code`, provider failures return `502`, and the Resend/Twilio keys never appear in any response.

## Webhooks

Set `PUBLIC_BASE_URL` to the server's public URL, then point the providers at:

| Provider | URL | Events |
|---|---|---|
| Resend | `POST /webhooks/resend` | `email.delivered`, `email.bounced`, `email.complained`, `email.failed`, `email.received` (inbound replies). Requires `RESEND_WEBHOOK_SECRET` (Svix signature); unsigned calls are refused. |
| Twilio inbound | `POST /api/webhooks/twilio/incoming` | Set as the number's "A message comes in" webhook. |
| Twilio status | `POST /api/webhooks/twilio/status` | Set automatically on every send. |
| Any inbound email | `POST /webhooks/email/inbound` | JSON `{ "from": "...", "text": "..." }` with `Authorization: Bearer $DASHBOARD_TOKEN`. Use this for Gmail (Apps Script / Zapier forwarding replies). |

Both Twilio webhooks require a valid `X-Twilio-Signature` (checked with the Twilio SDK against `PUBLIC_BASE_URL` + path, so `PUBLIC_BASE_URL` must match the URL configured in Twilio). Without `TWILIO_AUTH_TOKEN` they refuse every request. The older `/webhooks/twilio/inbound` and `/webhooks/twilio/status` URLs still work.

Unsubscribe links (`/unsubscribe/:id/:token`) are signed with HMAC using `APP_SECRET`. They support GET and RFC 8058 one-click POST, and set `email_opt_out`.

## Dashboard

`serve` hosts the dashboard (see Daily workflow) and the Lead Details page. Campaign, tracker and outreach endpoints live in `src/web/campaignRoutes.ts`: `/api/campaigns`, `/api/tracker`, `/api/leads/:id/outreach`, `/api/leads/:id/form`, `/api/leads/:id/deal`, `/api/follow-ups`, `/api/revenue`, `/api/usage` and `/api/export/leads.csv`. Previews are built and deployed through `/api/leads/:id/preview` and `/api/leads/:id/preview/deploy`, and served locally at `/previews/<slug>/` with `noindex` headers.

The server listens on 127.0.0.1. Without `DASHBOARD_TOKEN` the API answers only same-origin requests from this computer; it refuses to listen on other interfaces without a token.

## Compliance notes

- **SMS (TCPA / CTIA):** cold texting US numbers without prior consent can cost $500–$1,500 per message. `SMS_REQUIRE_CONSENT=true` (the default) blocks texts to any lead without recorded consent. Set consent via a CSV `sms_consent` column, `approve --sms-consent`, or the checkbox on the Lead Details page. Texts aren't sent during quiet hours, and every text carries opt-out instructions. Keep Twilio Advanced Opt-Out enabled (the default) and register your number for A2P 10DLC. Nothing here works around Twilio's opt-out handling: opt-outs are mirrored into the CRM permanently.
- **Email (CAN-SPAM / GDPR):** every email gets your physical address and a working unsubscribe link. Opt-outs, bounces and spam complaints are added to a permanent suppression list. For EU/UK prospects, check you have a lawful basis before emailing.
- Use a separate sending subdomain (e.g. `mail.your-domain.com`) with SPF, DKIM and DMARC set up, and keep the daily caps low while it warms up.
- **Contact forms:** a site that says "no solicitation" (or similar) is excluded and never contacted. CAPTCHAs are never bypassed; those leads are marked "send by hand".
- **One message plus one follow-up** per business across all channels, and none after an opt-out or a "no".

## Tests

```bash
npm test         # node:test, with fake fetch/AI/senders — no network or keys needed
npm run typecheck
```
