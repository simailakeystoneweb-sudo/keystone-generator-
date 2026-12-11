# Audit summary

All four batches are complete. **14 findings, all fixed**, each with a regression test (`npm test`, tests named
`audit <ID>: …`).

| ID | Sev. | Area | One line |
|---|---|---|---|
| E1 | high | Resend/Twilio | Dry runs counted as real contact and blocked the later live send |
| T8 | high | Twilio | SMS quiet hours used the server's time zone — 5am texts possible for California leads |
| X1 | high | Web | Cross-site requests could approve drafts and trigger Send due |
| X13 | high | Web | Dashboard/API exposed to the local network; DNS rebinding / tunnel bypass |
| C1 | medium | Claude | Long stored analysis broke later email/SMS generation |
| C3 | medium | Claude | No token usage tracking (now reported for the cost dashboard) |
| E2 | medium | Resend | Live email possible without a postal address (CAN-SPAM) |
| E3 | medium | Resend | Default `APP_SECRET` made unsubscribe links forgeable |
| X14 | medium | Web | Link scanners could unsubscribe leads via GET |
| C2 | low | Claude | Long scraped fields caused confusing 400s |
| C4 | low | Claude | Status checks counted against the AI rate limit |
| C5 | low | Claude | Email prompt didn't require stating who/why up front |
| T11 | low | Twilio | One paid Claude call per inbound text (auto-responder bursts) |
| T12 | low | Twilio | Texts from unknown numbers were silently dropped |
| X10 | low | Web | `POST /api/run` sent by default |
| X5 | low | Web | Stack traces in error responses |

## Before enabling live outreach

1. `APP_SECRET` (≥ 24 random chars), `SENDER_PHYSICAL_ADDRESS`, `OUTREACH_FROM_EMAIL` on a Resend-verified domain.
2. `RESEND_WEBHOOK_SECRET`, `TWILIO_AUTH_TOKEN`, and `PUBLIC_BASE_URL` matching the URLs configured in Resend/Twilio.
3. `TIMEZONE=America/Los_Angeles`; keep `SMS_REQUIRE_CONSENT=true`.
4. Keep `HOST=127.0.0.1`. If you expose webhooks through a tunnel, set `DASHBOARD_TOKEN` first.
5. Test with `DRY_RUN=true` first — dry runs no longer affect lead status, so switching to live afterwards is safe.
