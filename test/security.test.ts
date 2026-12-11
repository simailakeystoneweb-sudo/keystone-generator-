import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createApp } from "../src/web/server.js";
import { makePipeline, testConfig } from "./helpers.js";

type Res = { status: number; body: string };
function request(port: number, opts: { method?: string; path: string; headers?: Record<string, string>; body?: string }): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method: opts.method ?? "GET", path: opts.path, headers: opts.headers }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function withServer(fn: (port: number, ctx: ReturnType<typeof makePipeline>) => Promise<void>, token = "") {
  const cfg = testConfig();
  cfg.dashboardToken = token;
  const ctx = makePipeline(cfg);
  const server = createApp(cfg, ctx.pipeline, null).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  try {
    await fn((server.address() as AddressInfo).port, ctx);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

function seedApprovableLead(ctx: ReturnType<typeof makePipeline>) {
  const { lead } = ctx.crm.upsertBusiness({ businessName: "Joe's", phone: "(512) 555-0100", source: "t", sourceId: "1" });
  ctx.crm.updateLead(lead.id, { email: "joe@joes.com" });
  ctx.crm.saveDraft(lead.id, { emailSubject: "Hi", emailBody: "Body", smsBody: "", reasoning: "" });
  ctx.crm.setStatus(lead.id, "pending_approval", "t", { force: true });
  return lead.id;
}

test("audit X1: a cross-site page can't approve drafts or trigger sends (no-token mode)", async () => {
  await withServer(async (port, ctx) => {
    const id = seedApprovableLead(ctx);
    const host = `127.0.0.1:${port}`;
    // A form/text "simple request" from another site: no preflight, so it must be refused outright.
    const simple = await request(port, { method: "POST", path: `/api/leads/${id}/approve`, headers: { Host: host, "Content-Type": "text/plain" }, body: "x" });
    assert.equal(simple.status, 415);
    const formPost = await request(port, { method: "POST", path: "/api/send-due", headers: { Host: host, "Content-Type": "application/x-www-form-urlencoded" } });
    assert.equal(formPost.status, 415);
    const crossOrigin = await request(port, {
      method: "POST", path: `/api/leads/${id}/approve`, headers: { Host: host, "Content-Type": "application/json", Origin: "https://evil.example" }, body: "{}",
    });
    assert.equal(crossOrigin.status, 403);
    const crossSite = await request(port, { method: "POST", path: "/api/send-due", headers: { Host: host, "Content-Type": "application/json", "Sec-Fetch-Site": "cross-site" }, body: "{}" });
    assert.equal(crossSite.status, 403);
    assert.equal(ctx.crm.latestDraft(id)!.approved, false, "nothing was approved");
    assert.equal(ctx.email.sent.length, 0, "nothing was sent");

    // The dashboard's own same-origin JSON request still works.
    const ok = await request(port, {
      method: "POST", path: `/api/leads/${id}/approve`, headers: { Host: host, "Content-Type": "application/json", Origin: `http://${host}`, "Sec-Fetch-Site": "same-origin" }, body: "{}",
    });
    assert.equal(ok.status, 200);
    assert.equal(ctx.crm.latestDraft(id)!.approved, true);
  });
});

test("audit X13: without a token the API only answers requests addressed to localhost (blocks DNS rebinding / tunnels)", async () => {
  await withServer(async (port) => {
    assert.equal((await request(port, { path: "/api/stats", headers: { Host: "attacker.example" } })).status, 403);
    assert.equal((await request(port, { path: "/api/stats", headers: { Host: "abc123.ngrok.app" } })).status, 403);
    assert.equal((await request(port, { path: "/api/stats", headers: { Host: `localhost:${port}` } })).status, 200);
  });
  // With a token, any host may call it — but only with the token.
  await withServer(async (port) => {
    assert.equal((await request(port, { path: "/api/stats", headers: { Host: "crm.example.com" } })).status, 401);
    assert.equal((await request(port, { path: "/api/stats", headers: { Host: "crm.example.com", Authorization: "Bearer tok-123" } })).status, 200);
  }, "tok-123");
});

test("audit X14: GET on an unsubscribe link only shows a confirmation; POST unsubscribes", async () => {
  await withServer(async (port, ctx) => {
    const id = seedApprovableLead(ctx);
    const path = new URL(ctx.pipeline.unsubscribeUrl(id)).pathname;
    const get = await request(port, { path });
    assert.equal(get.status, 200);
    assert.match(get.body, /<form method="post">/);
    assert.equal(ctx.crm.getLead(id)!.emailOptOut, false, "a link scanner's GET doesn't opt the lead out");
    const oneClick = await request(port, { method: "POST", path, headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
    assert.equal(oneClick.status, 200);
    assert.equal(ctx.crm.getLead(id)!.emailOptOut, true);
    assert.equal((await request(port, { path: path.replace(/\/[^/]+$/, "/forged-token-forged-token-forged") })).status, 400);
  });
});

test("audit X10/X5: /api/run never sends unless asked; errors come back as JSON without stack traces", async () => {
  await withServer(async (port, ctx) => {
    const id = seedApprovableLead(ctx);
    ctx.pipeline.approve(id);
    const host = `127.0.0.1:${port}`;
    const run = await request(port, { method: "POST", path: "/api/run", headers: { Host: host, "Content-Type": "application/json" }, body: "{}" });
    assert.equal(run.status, 200);
    assert.equal(ctx.email.sent.length, 0);
    const bad = await request(port, { method: "POST", path: "/api/run", headers: { Host: host, "Content-Type": "application/json" }, body: "{not json" });
    assert.equal(bad.status, 400);
    assert.deepEqual(JSON.parse(bad.body), { error: "invalid JSON" });
    assert.doesNotMatch(bad.body, /at .*\.js|node_modules/);
    assert.equal((await request(port, { path: "/api/leads?limit=abc", headers: { Host: host } })).status, 200);
  });
});
