# Batch 4 — Cross-cutting: access control, browser security, errors, data, API usage

Files: `src/web/server.ts`, `src/web/security.ts`, `src/web/sendRoutes.ts`, `src/web/dashboard.html`,
`src/web/lead.html`, `src/cli.ts`, `src/crm/db.ts`.

## Checked and OK

- **XSS:** every value inserted into `innerHTML` in `dashboard.html` and `lead.html` is escaped with `esc()` or is a
  number/constant from the server; toasts and errors use `textContent`; the website link can't become
  `javascript:` (non-http values get an `https://` prefix). Inbound SMS/email bodies, AI text and provider
  errors are all escaped.
- **Data integrity:** `tx()` callbacks are synchronous (no awaits inside a transaction); nested calls join the
  outer transaction; migrations are versioned and idempotent (tested on an old-schema database).
- **Paid API calls:** Claude only runs on explicit actions (Analyze / Generate / Draft) or a reply that needs
  triage; Hunter.io only when an email or contact name is missing; dashboard polling hits only local SQLite.

## Findings

| ID | Severity | Finding | Fix |
|---|---|---|---|
| X1 | high | **Cross-site request forgery.** With no `DASHBOARD_TOKEN`, any web page open in your browser could send a plain form/text `POST` to `http://localhost:3000/api/leads/:id/approve` and `/api/send-due` (no CORS preflight needed), approving drafts and sending real emails/texts. The "localhost only" guard didn't help: the request comes from your own browser, i.e. from localhost. | New `apiGuard` on all of `/api`: writes must be `application/json` (forces a preflight that this server never approves), and requests whose `Origin` / `Sec-Fetch-Site` say they come from another site are refused. |
| X13 | high | **Network exposure.** The server listened on all interfaces; with no token, anyone on the same Wi-Fi could call approve / send-due / run / find. DNS rebinding or a tunnel (ngrok) would also make outside requests look local. | Listens on `127.0.0.1` by default (`HOST`); `HOST=0.0.0.0` refuses to start without a token. Without a token the API also requires a `localhost` Host header, which blocks DNS rebinding and tunnelled requests. |
| X14 | medium | `GET /unsubscribe/...` opted the lead out immediately. Corporate email security scanners pre-fetch links, so leads were opted out without ever clicking. | GET shows a confirmation button; the opt-out happens on POST (the button, or a mail client's RFC 8058 one-click POST). |
| X10 | low | `POST /api/run` sent messages unless the body said `"send": false`, so a bare call could send. | Sends only with an explicit `{"send": true}`. |
| X5 | low | Errors outside the wrapped routes (malformed JSON, `?limit=abc`) went to Express's default handler, which returns HTML with a stack trace when `NODE_ENV` isn't `production`. | A final JSON error handler (`{"error": "invalid JSON"}` / `"internal error"`); `limit` is clamped. |
