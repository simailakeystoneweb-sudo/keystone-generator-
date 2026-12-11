# Batch 2 — Resend email

Files: `src/services/email/resend.ts`, `src/services/email/index.ts`, `src/channels/email.ts`,
`src/web/sendRoutes.ts` (email routes), the Resend webhook in `src/web/server.ts`, `src/services/delivery.ts`.

## Checked and OK

- **Key handling:** `RESEND_API_KEY` is only passed to the Resend SDK in `createEmailSender`. Rejection and
  provider messages returned to the browser are Resend's own error text (e.g. "domain is not verified"), which
  never contains the key. A test scans every send-route response for the key.
- **Pre-send checks:** lead loaded → has email → the posted address equals the lead's address (the API can't be
  used to email arbitrary people) → `email_opt_out` → `do_not_contact` → suppression list. Nothing is sent and the
  lead is not changed when any check fails.
- **Record + lead update:** `OUTBOUND / EMAIL / RESEND` with `provider_message_id`, `subject`, `body` (the exact
  text sent, footer included) and `sent_at`; `email_status = SENT`, `last_contacted_at`, first contact → `sent`.
- **Double sends:** idempotency keys (stored on success and forwarded to Resend) plus a per-lead send lock.
- **Header injection:** subject must be one line; the From display name is stripped of `\r \n " < > \`.
- **Webhook:** Svix signature (HMAC-SHA256 over `id.timestamp.body`, 5-minute tolerance, multiple signatures),
  always required — unsigned or forged calls get 401, a missing secret gets 503. Replays are harmless: delivery
  status never moves backwards and inbound replies are de-duplicated by `email_id`.
- **Unsubscribe:** RFC 8058 one-click POST and GET; sets `email_opt_out` only; tokens compared in constant time.

## Findings

| ID | Severity | Finding | Fix |
|---|---|---|---|
| E1 | high | A dry-run send marked the lead contacted (`email_status`, `last_contacted_at`, stage → sent, funnel count), and the automation's "already sent" check and daily caps counted dry-run records. After testing with `DRY_RUN=true` and going live, **Send due silently skipped every tested lead** and the funnel showed contacts that never happened. Same for SMS. | Dry runs are still recorded (provider `DRY_RUN`, event `email.dry_run`) but never change the lead. In live mode, "already sent" and daily caps ignore dry-run records; in dry-run mode they still count, so the scheduler doesn't repeat itself. |
| E2 | medium | Live email could be sent with an empty `SENDER_PHYSICAL_ADDRESS` — commercial email without a postal address violates CAN-SPAM. | Live sends are refused (`NOT_CONFIGURED`) until it's set; the modal shows why. Dry runs are allowed. |
| E3 | medium | `APP_SECRET` defaulted to `change-me`. Anyone who knows the default can compute valid unsubscribe links and opt out any lead ID. | A missing/short/placeholder secret is replaced with a random per-process secret (dry runs still work) and live email is refused until a real secret (≥ 24 chars) is set. Startup prints a warning. |

## Deferred (new requirement, built in the outreach phase)

- **One message per business plus at most one follow-up** is not yet enforced in `sendLeadEmail`; it's part of
  the outreach-limits work, together with contact-form messages.

## Notes (no change)

- Resend's `email.received` webhook payload may not include the message body; the handler then classifies the
  subject line only. Forwarding replies through `/webhooks/email/inbound` (with the text) avoids this.
