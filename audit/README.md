# Code audit — Claude, Resend, Twilio

The original multi-agent audit stopped at a usage limit with nothing saved. This rerun is done in
four small batches; each batch's findings are written here and committed before the next batch starts.

| Batch | Scope | File | Status |
|---|---|---|---|
| 1 | Claude integration (`src/ai/*`, `src/web/aiRoutes.ts`) | [01-claude.md](01-claude.md) | done — 5 findings, all fixed |
| 2 | Resend email (`src/services/email/*`, `src/channels/email.ts`, send routes, Resend webhook) | [02-resend.md](02-resend.md) | done — 3 findings, all fixed |
| 3 | Twilio SMS + webhooks (`src/services/sms/*`, `replies.ts`, `delivery.ts`) | [03-twilio.md](03-twilio.md) | done — 3 findings, all fixed |
| 4 | Cross-cutting: auth/CSRF, XSS, rate limits, CRM data integrity, API usage | [04-cross-cutting.md](04-cross-cutting.md) | done — 5 findings, all fixed |

Severity: **high** = can send to the wrong person, leak a secret, or break a core flow;
**medium** = wrong behaviour in a realistic case; **low** = edge case or hardening.
Every fixed finding has a regression test named `audit <ID>: …`. See [SUMMARY.md](SUMMARY.md).
