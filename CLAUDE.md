# Keystone Lead Generator: playbook for Claude Code

This repo finds local businesses with weak websites, builds each a preview of a better site, drafts outreach, and tracks the results. You run it on the owner's computer. Read `README.md` for setup and the dashboard.

## The owner's rules (always follow these)

1. Never send anything without my approval. Show me every message first.
2. One message per business, plus at most one follow-up when I ask for it. Always check leads.csv first.
3. Skip any business whose website says no solicitation or anything like it.
4. If a form has a CAPTCHA, don't try to get around it. Mark the business "send by hand" and move on.
5. Use only real info from the business's own website and Google listing. Never invent reviews, prices, awards or services.
6. Every preview page gets `<meta name="robots" content="noindex">`, so it never competes with their real site on Google.
7. Every message says honestly who I am and why I'm writing.

What they mean here:

- **Approval** means the owner said yes in this conversation to that exact message (or approved it in the dashboard). A yes for one business isn't a yes for the next.
- **leads.csv** is `data/leads.csv`, kept in sync with the database. Check it (or `npm run dev -- leads`) before contacting anyone. The app also blocks a third cold message by itself, but check anyway.
- Contact details come only from the business's own site or Google listing. If an email or owner name isn't published, leave it blank. Never guess one.
- Previews get `noindex, nofollow`, the "Unofficial concept preview created by Keystone Web Agency" banner and the footer credit automatically. Don't remove them.
- Never add testimonials, licenses, certifications, awards, prices or service claims that aren't in the business's own materials.

## Safety and secrets

- Keys live only in `.env` (gitignored). Never print them, paste them into chat, put them in code, or commit `.env` or `data/`.
- Never change `DRY_RUN`, `APPROVAL_MODE` or `SMS_REQUIRE_CONSENT` unless the owner asks in this conversation.
- Never clear an opt-out (`email_opt_out`, `sms_opt_out`, `do_not_contact`). Only the owner does that, in the dashboard.
- Opt-outs, "not interested" and "no solicitation" are final.

## How to run things

```bash
npm run serve                      # dashboard: http://localhost:3000
npm run dev -- <command>           # any CLI command below
```

The sender's name, title, agency, phone and website come from `.env` (`SENDER_*`). Use them as they are.

## The process

Stop at each **checkpoint** and wait for the owner.

1. **Find leads.** `npm run dev -- campaign` searches around `CAMPAIGN_CENTER` and `CAMPAIGN_AREAS` (defaults in `.env`). Pass `--industries hvac,plumbing` or `--target 20` to narrow it. It skips known businesses, franchises, chains, strong websites and "no solicitation" sites, then scores the rest out of 100. **Checkpoint:** show the qualified leads (score, name, city, main website problems, price range) and ask which to build previews for.
2. **Build previews.** `npm run dev -- preview --id N` writes `data/sites/<slug>/index.html` and screenshots in `data/shots/`. Look at the desktop and phone screenshots yourself. If something is wrong or invented, rebuild or fix the HTML by hand (verified facts only). **Checkpoint:** show the owner the screenshots and ask before deploying.
3. **Deploy.** `npm run dev -- deploy --id N` publishes `<slug>-preview` on Netlify, checks it loads with noindex, and takes live screenshots.
4. **Draft outreach.** `npm run dev -- outreach --id N` drafts the email, text, contact-form note, follow-ups and call points, all with the preview link. **Checkpoint:** show every message word for word. Apply the owner's edits in the dashboard (or the draft), then approve with `npm run dev -- approve --id N` only when they say so.
5. **Send.**
   - Email and text: the owner clicks **Send Email…** / **Send Text…** on the lead page, or says "send it" for that business, and then you run `npm run dev -- send --id N`. Texts also need recorded SMS consent.
   - Contact form: follow "Contact forms" below.
6. **Follow up.** `npm run dev -- follow-ups` lists businesses with no reply 6 or more days after the first message. Only when the owner asks: show the stored follow-up word for word, get their OK, then run `npm run dev -- send-follow-up --id N --channel email` (or `sms`), or let them click **Send follow-up email…** on the lead page. There's never a second follow-up, and none after a reply.
7. **Summarize.** `npm run dev -- export` and `npm run dev -- stats`. Report previews built and deployed, messages sent by channel, send-by-hand leads, replies, interested leads, follow-ups due, and the API costs from the dashboard's **API costs** tab.

## Contact forms (Playwright MCP)

Only for a lead with **approved** outreach whose contact-form note you've shown the owner.

1. Check `data/leads.csv`: skip the business if it has already been contacted on any channel (a form note would then be its follow-up, which needs the owner to ask for it), replied, opted out, or is marked skipped.
2. Open their contact page (`contactFormUrl`, or find it from their homepage).
3. Read the page. If it says no solicitation, no sales calls, or anything like it: stop, run `npm run dev -- form-blocked --id N --reason no-solicitation --url <page>`, tell the owner, and move on. That business is never contacted on any channel.
4. If there's a CAPTCHA (reCAPTCHA, hCaptcha, Turnstile, a "prove you're human" puzzle or question): don't attempt it. Run `npm run dev -- form-blocked --id N --reason captcha` and move on. Use `--reason no-form` when there's no form.
5. Fill in only what the form asks for, using the sender's real details from `.env` and the approved note exactly as approved. Never tick newsletter or marketing boxes for them. Never pick options that misstate who you are or why you're writing.
6. Screenshot the filled-in form and show it to the owner. **Submit only after they say yes.**
7. After submitting, save a screenshot of the confirmation to `data/shots/<slug>-form-sent.png`, then record it:
   `npm run dev -- form-sent --id N --url <form page> --screenshot data/shots/<slug>-form-sent.png`
   This counts as the business's first message and schedules the follow-up date.
8. If submitting fails or shows an error, don't retry more than once. Tell the owner.

## Code conventions

- TypeScript (ESM) on Node 22, Express 5, SQLite through `node:sqlite`, zod for input validation, `node:test` for tests.
- Run `npm run typecheck` and `npm test` before every commit. Tests use fakes and need no keys or network.
- Every call to Claude, Google Places, Netlify, Resend or Twilio records its cost in `api_usage`. Keep it that way for new calls.
- Outreach limits live in `src/services/outreach.ts`; sending checks in `src/services/email/resend.ts` and `src/services/sms/twilio.ts`. Don't add a code path that sends without them.
