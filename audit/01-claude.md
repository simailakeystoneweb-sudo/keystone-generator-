# Batch 1 — Claude integration

Files: `src/ai/claude.ts`, `src/ai/personalize.ts`, `src/web/aiRoutes.ts`, the AI parts of `src/pipeline.ts`.

## Checked and OK

- **Key handling:** `ANTHROPIC_API_KEY` is read only in `createClaudeService` (server). It never appears in a
  response: `/api/ai/status` returns only `{configured, model}`, and provider errors are mapped to generic
  messages (details go to the server log).
- **SDK usage:** `beta.messages.parse` with `output_config.format` (`betaZodOutputFormat`), adaptive
  thinking, effort, and `fallbacks: "default"` + `server-side-fallback-2026-07-01` matches the current API
  for `claude-opus-5-5`. Every output schema converts to JSON schema (tested through the real format object).
- **Refusal / truncation:** `stop_reason` `refusal` and `max_tokens` are handled before reading output.
- **Prompt injection:** scraped/user data is wrapped in tags and marked untrusted in every system prompt.
- **No sending:** no AI route or AI pipeline method calls an email/SMS sender (generated copy is saved as
  an unapproved draft).
- **Access:** every `/api/ai/*` route is behind `DASHBOARD_TOKEN`, or localhost-only when no token is set.

## Findings

| ID | Severity | Finding | Fix |
|---|---|---|---|
| C1 | medium | `analyzeLead` stored model text without length limits, but `generateColdEmail`/`SMS`/`FollowUp` validate a passed-in analysis strictly (summary ≤ 2000, offer ≤ 1000…). An unusually long analysis made every later Generate call fail with a 400 "invalid request". | Output is clipped to shared `ANALYSIS_LIMITS`, so a stored analysis always round-trips. |
| C2 | low | `leadToInput` passed scraped fields through unclipped; a long scraped contact name (> 120) or URL (> 500) caused the same confusing 400. | Fields are clipped to the schema limits. |
| C3 | medium | No record of token usage, so API costs couldn't be monitored (needed for the campaign cost dashboard). | `ClaudeService` takes an `onUsage` hook, called for every API response with input/output/cache tokens. Storage and cost reporting are wired in the campaign phase. |
| C4 | low | `/api/ai/status` (no Claude call; loaded on every Lead Details page view) counted toward `AI_RATE_LIMIT_PER_MINUTE`, so reloading the page could block real AI requests. | Status is mounted before the limiter. |
| C5 | low | Rule 7 (every message says who you are and why you're writing) was only explicit in the SMS prompt. | Email prompt now requires sender name, agency and reason within the first two sentences. |

## Notes (no change)

- The client uses a 120 s timeout with 2 retries, so a stuck call can take up to ~6 minutes before failing.
  Acceptable for interactive generation; revisit if campaign batches feel slow.
- `runAll` drafts every enriched lead with Claude. It skips leads the rules would discard *before* calling
  Claude; campaign-level spend caps are added in the campaign phase.
