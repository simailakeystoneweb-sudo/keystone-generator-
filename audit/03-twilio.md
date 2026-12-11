# Batch 3 — Twilio SMS and webhooks

Files: `src/services/sms/twilio.ts`, `src/services/sms/phone.ts`, `src/services/sms/timezone.ts` (new),
`src/services/replies.ts`, `src/services/delivery.ts`, the Twilio webhooks in `src/web/server.ts`,
opt-out handling in `src/crm/db.ts`.

## Checked and OK

- **Credentials:** `TWILIO_AUTH_TOKEN` is used only to build the SDK client and to verify webhook signatures;
  never returned to the browser.
- **Pre-send checks:** valid E.164 number that matches the lead's own → `sms_opt_out` → `do_not_contact` →
  suppression list → recorded consent → quiet hours. Nothing is sent and the lead isn't changed on failure.
- **Webhook security:** `X-Twilio-Signature` verified with the Twilio SDK (`validateRequest`) against
  `PUBLIC_BASE_URL` + the exact path; forged/unsigned → 403; no auth token → 503 (fails closed, also in dry-run
  mode). Retries are de-duplicated by `MessageSid`.
- **Compliance:** STOP / STOPALL / UNSUBSCRIBE / CANCEL / END / QUIT (+ OPTOUT, REVOKE) are matched as the whole
  message, like carriers do; "End of day works" is *not* an opt-out. We never auto-reply (Twilio Advanced Opt-Out
  sends the STOP/HELP/START confirmations). Every outreach text carries "Reply STOP to opt out."
- **Permanence:** opt-outs are only cleared by `setContactPreferences` (an explicit dashboard change, logged).
  START, re-imports, enrichment, approvals and consent checkboxes cannot clear them; consent can't be recorded
  while opted out. A STOP also suppresses the *number*, so another lead with the same phone, or a lead imported
  later, can't be texted either. Twilio error 21610 is mirrored as an opt-out.

## Findings

| ID | Severity | Finding | Fix |
|---|---|---|---|
| T8 | high | Quiet hours were checked in the server's `TIMEZONE` (default `America/New_York`), not the recipient's. With the default, a California lead could be texted from **5:00am Pacific** — TCPA quiet hours (8am–9pm) apply in the recipient's local time. | Quiet hours use the lead's state (from its address) → time zone. A US number with no address must be outside quiet hours on *both* coasts. `.env.example` now defaults `TIMEZONE=America/Los_Angeles`. |
| T11 | low | Every non-keyword inbound text triggered a Claude classification, so a business's auto-responder (or a burst of texts) caused one paid API call per message. | At most one Claude classification per lead per 10 minutes; later messages are still recorded, still mark the lead replied, and opt-outs are still honoured immediately. |
| T12 | low | A text from a number that matched no lead (e.g. the owner replying from a cell phone) was dropped without a trace unless it was STOP. | Logged as an `sms.unknown_sender` event with the number and message. |

## Notes (no change)

- `PUBLIC_BASE_URL` must match the webhook URL configured in Twilio exactly (scheme, host, no trailing path),
  or every webhook fails signature verification with 403. This is documented in the README.
- Split-time-zone states use the zone most of the state is in; all of the current campaign area is Pacific.
