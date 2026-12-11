import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { CRM } from "../src/crm/db.js";
import { ClaudeService, type ClaudeClient } from "../src/ai/claude.js";
import { extractBrand } from "../src/previews/brand.js";
import { localBusinessSchema, sanitizePreviewHtml, PREVIEW_CSP } from "../src/previews/sanitize.js";
import { NetlifyClient, NetlifyError, previewHeadersFile } from "../src/previews/netlify.js";
import { PreviewService, primaryActionFor } from "../src/previews/builder.js";
import { Screenshotter } from "../src/previews/screenshots.js";
import { testConfig } from "./helpers.js";

const agency = { agencyName: "Keystone Web Agency", senderName: "Simaila Jobe", senderTitle: "Co-Founder / Web Designer", offer: "Websites", bookingUrl: "" };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20_000, 7)]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(30_000, 3)]);

const ctx = {
  businessName: "Garcia Heating & Air",
  agencyName: "Keystone Web Agency",
  agencyUrl: "https://keystonewebagency.com",
  designerName: "Simaila Jobe",
  allowedImages: ["logo.png", "photo-1.jpg"],
  currentWebsite: "http://garcia-hvac.com",
  structuredData: localBusinessSchema({ name: "Garcia Heating & Air", address: "123 Main St, Corona, CA 92880, USA", phone: "+19515550100", email: null, website: "http://garcia-hvac.com", mapsUrl: "https://maps.google.com/?cid=1", city: "Corona" }),
};

const NASTY = `Sure! Here's the page:
\`\`\`html
<!doctype html><html><head><title>Garcia Heating &amp; Air | HVAC in Corona, CA</title>
<meta name="robots" content="index, follow"><meta http-equiv="refresh" content="0;url=https://evil.example">
<link rel="stylesheet" href="https://cdn.example/x.css"><style>@import url(https://evil.example/a.css); .hero{background:url('photo-1.jpg')} .x{background:url(https://tracker.example/p.gif)}</style>
<script>alert(1)</script><script type="application/ld+json">{"@type":"LocalBusiness","aggregateRating":{"ratingValue":5}}</script></head>
<body><h1 onclick="steal()">Garcia Heating &amp; Air</h1><img src="logo.png" alt="logo"><img src="https://stock.example/hvac-guy.jpg" alt="stock">
<img src="photo-1.jpg" srcset="https://evil.example/x.jpg 2x" onerror="x()"><a href="tel:+19515550100">Call</a><a href="javascript:alert(1)">bad</a>
<a href="https://maps.google.com/?cid=1">Map</a><a href="https://competitor.example">Other</a><iframe src="https://evil.example"></iframe>
<form action="https://evil.example/collect"><input name="email"></form></body></html>
\`\`\``;

test("sanitizer: strips active/external content, keeps verified links and local images, adds banner/credit/noindex/CSP", () => {
  const out = sanitizePreviewHtml(NASTY, ctx);
  assert.match(out, /^<!doctype html>/i);
  for (const bad of [/<script>alert/, /onclick|onerror/, /<iframe/, /<form/, /evil\.example/, /stock\.example/, /tracker\.example/, /cdn\.example/, /javascript:/, /competitor\.example/, /content="index, follow"/, /aggregateRating/]) {
    assert.doesNotMatch(out, bad, String(bad));
  }
  assert.match(out, /<img src="logo.png"/);
  assert.match(out, /<img src="photo-1.jpg"(?![^>]*srcset)/);
  assert.match(out, /background:url\('photo-1.jpg'\)/, "local image allowed in CSS");
  assert.match(out, /<a href="tel:\+19515550100">Call<\/a>/);
  assert.match(out, /<a href="https:\/\/maps\.google\.com\/\?cid=1" rel="nofollow noopener" target="_blank">Map<\/a>/);
  assert.match(out, /<a>Other<\/a>/, "unknown link keeps its text, loses the href");
  assert.equal((out.match(/<meta name="robots" content="noindex, nofollow">/g) ?? []).length, 1);
  assert.ok(out.includes(`content="${PREVIEW_CSP.replace("; frame-ancestors 'self'", "")}"`), "CSP meta (frame-ancestors only works as a header)");
  assert.match(previewHeadersFile(PREVIEW_CSP), /frame-ancestors 'self'/);
  assert.match(out, /<body><div class="ks-preview-banner" role="note">Unofficial concept preview created by <a href="https:\/\/keystonewebagency.com"[^>]*>Keystone Web Agency<\/a> for Garcia Heating &amp; Air\. This is not Garcia Heating &amp; Air's official website\.<\/div>/);
  assert.match(out, /Preview built for Garcia Heating &amp; Air by Simaila Jobe, <a[^>]*>Keystone Web Agency<\/a>/);
  const ld = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/.exec(out)![1]);
  assert.deepEqual(ld.address, { "@type": "PostalAddress", streetAddress: "123 Main St", addressLocality: "Corona", addressRegion: "CA", postalCode: "92880", addressCountry: "US" });
  assert.equal(ld.aggregateRating, undefined);
  assert.match(previewHeadersFile(PREVIEW_CSP), /X-Robots-Tag: noindex, nofollow/);
});

test("brand cues: theme colour, frequent non-grey colours, logo, real photos, their own words", () => {
  const html = `<html><head><meta name="theme-color" content="#0a4d8c"><style>a{color:#e4572e}.b{background:#e4572e}.c{color:#ffffff;border:#333}</style></head>
  <body><nav>Home About</nav><img src="/img/logo-garcia.png" alt="Garcia logo"><img src="/img/truck.jpg" width="800"><img src="/icons/fb.png">
  <p>Family-run AC repair and furnace installs in Corona since 2009.</p><footer>© 2016</footer></body></html>`;
  const b = extractBrand(html, "http://garcia-hvac.com/");
  assert.deepEqual(b.colors, ["#0a4d8c", "#e4572e"]);
  assert.equal(b.logoUrl, "http://garcia-hvac.com/img/logo-garcia.png");
  assert.deepEqual(b.imageUrls, ["http://garcia-hvac.com/img/truck.jpg"]);
  assert.match(b.text, /Family-run AC repair and furnace installs in Corona since 2009/);
  assert.doesNotMatch(b.text, /Home About|2016/, "nav and footer dropped");
});

function fakeNetlify(opts: { taken?: number; state?: string } = {}) {
  const log: string[] = [];
  let taken = opts.taken ?? 0;
  let polls = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    log.push(`${method} ${url.replace("https://api.netlify.com/api/v1", "")}`);
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    assert.equal((init?.headers as Record<string, string>)?.Authorization, "Bearer nf-token");
    if (method === "POST" && url.endsWith("/sites")) {
      if (taken-- > 0) return json({ errors: { subdomain: ["must be unique"] } }, 422);
      const name = JSON.parse(String(init?.body)).name;
      return json({ id: "site-123", name, ssl_url: `https://${name}.netlify.app`, admin_url: `https://app.netlify.com/sites/${name}` }, 201);
    }
    if (method === "POST" && url.includes("/deploys")) {
      const files = JSON.parse(String(init?.body)).files as Record<string, string>;
      return json({ id: "dep-9", state: "uploading", required: [files["/index.html"]] });
    }
    if (method === "PUT") return json({});
    if (method === "GET" && url.includes("/deploys/dep-9")) return json({ id: "dep-9", state: ++polls < 2 ? "processing" : opts.state ?? "ready", ssl_url: "https://garcia-heating-air-preview.netlify.app", error_message: "boom" });
    throw new Error(`unexpected ${method} ${url}`);
  }) as typeof fetch;
  return { log, client: new NetlifyClient({ token: "nf-token", fetchImpl, sleep: async () => {} }) };
}

test("Netlify: name collision fallback, digest deploy uploads only required files, polls until ready", async () => {
  const n = fakeNetlify({ taken: 1 });
  const site = await n.client.createSite("garcia-heating-air-preview");
  assert.match(site.name, /^garcia-heating-air-preview-[0-9a-f]{4}$/);
  const body = Buffer.from("<html>hi</html>");
  const d = await n.client.deploy(site.id, [{ path: "index.html", body }, { path: "logo.png", body: PNG }]);
  assert.equal(d.url, "https://garcia-heating-air-preview.netlify.app");
  assert.deepEqual(n.log.filter((l) => l.startsWith("PUT")), ["PUT /deploys/dep-9/files/index.html"], "unchanged logo not re-uploaded");
  assert.ok(n.log.filter((l) => l.startsWith("GET")).length >= 2, "polled");
  const sha = createHash("sha1").update(body).digest("hex");
  assert.ok(sha.length === 40);

  const bad = fakeNetlify({ state: "error" });
  await assert.rejects(bad.client.deploy("site-123", [{ path: "index.html", body }]), (e: unknown) => e instanceof NetlifyError && /boom/.test(e.message));
  await assert.rejects(bad.client.deploy("site-123", [{ path: "../etc/passwd", body }]), /bad file path/);
});

test("primary call to action follows the trade", () => {
  assert.equal(primaryActionFor("hvac"), "Call now");
  assert.equal(primaryActionFor("roofing"), "Get a free quote (call)");
  assert.equal(primaryActionFor("auto_detailing"), "Book a detail (call)");
});

async function chromiumAvailable(): Promise<boolean> {
  try {
    const { chromium } = await import("playwright");
    return existsSync(chromium.executablePath());
  } catch {
    return false;
  }
}

test("preview build → screenshots → deploy (fake Claude, fake site, fake Netlify, real Chromium)", { skip: !(await chromiumAvailable()) && "Chromium for Playwright not installed" }, async () => {
  const dataDir = mkdtempSync(path.join(tmpdir(), "keystone-preview-"));
  try {
    const cfg = { ...testConfig(), dataDir };
    cfg.sender = { ...cfg.sender, name: "Simaila Jobe", company: "Keystone Web Agency", website: "https://keystonewebagency.com" };
    const crm = new CRM(":memory:");
    const { lead } = crm.upsertBusiness({ businessName: "Garcia Heating & Air", phone: "(951) 555-0100", website: "http://garcia-hvac.com", city: "Corona", address: "123 Main St, Corona, CA 92880, USA", source: "google_places", sourceId: "pX" });
    crm.updateLead(lead.id, {
      category: "hvac", slug: "garcia-heating-air", googleMapsUrl: "https://maps.google.com/?cid=1",
      reviews: [{ firstName: "Maria", rating: 5, text: "Fixed our AC the same day.", publishTime: null }, { firstName: "Bob", rating: 2, text: "Late.", publishTime: null }],
      photos: [{ name: "places/pX/photos/1", widthPx: 1600, heightPx: 900, attributions: [{ displayName: "Garcia Heating", uri: null }] }],
    });

    let facts: Record<string, unknown> = {};
    const generated = `<!doctype html><html><head><title>Garcia Heating &amp; Air | HVAC in Corona, CA</title><style>body{font-family:system-ui;margin:0}.hero{padding:40px;background:#0a4d8c;color:#fff}</style></head>
      <body><header><img src="logo.png" alt="Garcia Heating &amp; Air logo" width="120"></header><section class="hero"><h1>Garcia Heating &amp; Air</h1><p>Family-run AC repair in Corona.</p>
      <a href="tel:+19515550100">Call now</a></section><img src="photo-1.jpg" alt="Garcia truck" style="max-width:100%"><script>track()</script></body></html>`;
    const client = {
      beta: {
        messages: {
          parse: async () => { throw new Error("not used"); },
          stream: (params: { messages: { content: string }[] }) => {
            facts = JSON.parse(/<business_facts>\n([\s\S]*)\n<\/business_facts>/.exec(params.messages[0].content)![1]);
            return { finalMessage: async () => ({ stop_reason: "end_turn", model: "claude-opus-5-5", usage: { input_tokens: 3000, output_tokens: 6000 }, content: [{ type: "text", text: generated }] }) };
          },
        },
      },
    } as unknown as ClaudeClient;
    const usage: string[] = [];
    const claude = new ClaudeService({ client, agency, onUsage: (u) => usage.push(u.operation) });

    const siteFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      const res = (body: BodyInit, type: string) => {
        const r = new Response(body, { status: 200, headers: { "content-type": type } });
        Object.defineProperty(r, "url", { value: url });
        return r;
      };
      if (url === "http://garcia-hvac.com" || url === "http://garcia-hvac.com/") {
        return res(`<html><head><meta name="theme-color" content="#0a4d8c"></head><body><img src="/logo.png" alt="logo"><img src="/truck.jpg" width="900"><p>Family-run AC repair and furnace installs in Corona.</p><p>No solicitors please? no — welcome!</p></body></html>`, "text/html");
      }
      if (url.endsWith("/logo.png")) return res(PNG, "image/png");
      if (url.endsWith("/truck.jpg")) return res(JPEG, "image/jpeg");
      if (url.startsWith("https://garcia-heating-air-preview.netlify.app")) return res(readFileSync(path.join(dataDir, "sites", "garcia-heating-air", "index.html")), "text/html");
      throw new Error(`unexpected fetch ${url}`);
    }) as typeof fetch;
    const places = { photo: async () => ({ bytes: JPEG, contentType: "image/jpeg" }) } as never;
    const shots = new Screenshotter(path.join(dataDir, "shots"));
    const n = fakeNetlify();
    const svc = new PreviewService({ crm, cfg, claude, places, netlify: n.client, screenshots: shots, fetchImpl: siteFetch, screenshotLive: false });

    const built = await svc.build(lead.id);
    const dir = path.join(dataDir, "sites", "garcia-heating-air");
    assert.equal(built.dir, dir);
    const html = readFileSync(path.join(dir, "index.html"), "utf8");
    assert.doesNotMatch(html, /track\(\)/);
    assert.match(html, /noindex, nofollow/);
    assert.match(html, /Photos from Google: Garcia Heating\./);
    for (const f of ["index.html", "_headers", "logo.png", "photo-1.jpg", "photo-2.jpg"]) assert.ok(existsSync(path.join(dir, f)), f);
    assert.deepEqual((facts.reviews as { firstName: string }[]).map((r) => r.firstName), ["Maria"], "only positive verified reviews are offered");
    assert.equal(facts.primaryAction, "Call now");
    assert.deepEqual(facts.brandColors, ["#0a4d8c"]);
    assert.deepEqual(usage, ["generateWebsitePreview"]);

    const afterBuild = crm.getLead(lead.id)!;
    assert.equal(afterBuild.previewStatus, "GENERATED");
    assert.ok(afterBuild.shots?.previewDesktop && existsSync(afterBuild.shots.previewDesktop));
    assert.ok(afterBuild.shots?.previewMobile && existsSync(afterBuild.shots.previewMobile));

    const { url } = await svc.deploy(lead.id);
    assert.equal(url, "https://garcia-heating-air-preview.netlify.app");
    const deployed = crm.getLead(lead.id)!;
    assert.equal(deployed.previewStatus, "DEPLOYED");
    assert.equal(deployed.previewUrl, url);
    assert.equal(deployed.previewSiteName, "garcia-heating-air-preview");
    assert.ok(n.log.includes("POST /sites"));

    // Redeploy reuses the same Netlify site.
    await svc.deploy(lead.id);
    assert.equal(n.log.filter((l) => l === "POST /sites").length, 1);

    // Rule 3: never build for a business that says no solicitation.
    crm.updateLead(lead.id, { noSolicitation: true });
    await assert.rejects(svc.build(lead.id), /no solicitation/);
    await shots.close();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
});
