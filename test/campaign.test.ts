import { test } from "node:test";
import assert from "node:assert/strict";
import { CRM } from "../src/crm/db.js";
import { CampaignRunner, planQueries, slugify } from "../src/campaigns/runner.js";
import { PlacesClient, distanceMiles } from "../src/campaigns/places.js";
import { scoreLead, recommendPrice } from "../src/campaigns/scoring.js";
import { knownFranchise, ChainDetector } from "../src/campaigns/franchise.js";
import { saysNoSolicitation, detectContactForm } from "../src/leads/enrich.js";
import { loadPriceTable, claudeCost, smsSegments } from "../src/campaigns/usage.js";
import { MODERN_SITE, OLD_SITE, testConfig } from "./helpers.js";

const NOW = new Date("2026-12-11T18:00:00Z");
const EASTVALE = { lat: 33.9636, lng: -117.564 };

// ---------------------------------------------------------------- pure pieces

test("100-point score: components, caps and total", () => {
  const max = scoreLead({
    industry: "hvac", website: null, audit: null, rating: 4.9, reviewCount: 220, latestReviewAt: new Date("2026-11-20"),
    phone: "+19515550100", email: "owner@x.com", contactFormUrl: "https://x.com/contact", ownerName: "Maria", now: NOW,
  });
  assert.deepEqual(
    [max.websiteOpportunity, max.purchasingAbility, max.activityReputation, max.contactAvailability, max.recurringPotential, max.total],
    [30, 20, 20, 15, 15, 100],
  );
  const weak = scoreLead({
    industry: "auto_detailing", website: "https://x.com", audit: { url: "", reachable: true, https: true, loadMs: 300, pageKb: 50, title: "t", metaDescription: "d", findings: [] },
    rating: 3.2, reviewCount: 2, latestReviewAt: new Date("2024-01-01"), phone: null, email: null, contactFormUrl: null, ownerName: null, now: NOW,
  });
  assert.ok(weak.total < 30, `weak lead ${weak.total}`);
  assert.equal(weak.reasons.length, 5);
});

test("pricing tiers follow trade and business size", () => {
  assert.equal(recommendPrice({ industry: "auto_detailing", reviewCount: 10, hasWebsite: true }).tier, "BASIC");
  const hvac = recommendPrice({ industry: "hvac", reviewCount: 40, hasWebsite: false });
  assert.deepEqual([hvac.tier, hvac.low, hvac.high, hvac.estimate], ["PROFESSIONAL", 750, 1200, 975]);
  assert.match(hvac.rationale, /domain\/hosting/);
  assert.equal(recommendPrice({ industry: "plumbing", reviewCount: 180, hasWebsite: true }).tier, "ADVANCED");
  assert.equal(recommendPrice({ industry: "general_contractor", reviewCount: 500, hasWebsite: true }).tier, "ADVANCED");
});

test("franchise / chain / no-solicitation / CAPTCHA detection", () => {
  assert.equal(knownFranchise("Roto-Rooter Plumbing & Water Cleanup"), "roto-rooter");
  assert.equal(knownFranchise("Mr. Rooter Plumbing of Corona"), "mr. rooter");
  assert.equal(knownFranchise("Garcia Heating & Air - Carrier Factory Authorized Dealer"), null, "manufacturer names are fine");
  const chains = new ChainDetector();
  for (const city of ["Corona", "Ontario", "Riverside"]) chains.observe(`Sparkle Auto Spa ${city}`, null);
  assert.equal(chains.isChain("Sparkle Auto Spa Chino", null), true);
  assert.equal(chains.isChain("Joe's Detailing", null), false);

  assert.equal(saysNoSolicitation("<footer>No solicitation please.</footer>"), true);
  assert.equal(saysNoSolicitation("<p>We do not accept solicitations of any kind</p>"), true);
  assert.equal(saysNoSolicitation("<p>Serving Corona since 1998</p>"), false);
  assert.deepEqual(detectContactForm('<form><textarea name="m"></textarea><div class="g-recaptcha"></div></form>'), { hasForm: true, captcha: true });
  assert.deepEqual(detectContactForm('<form><input name="q"></form>'), { hasForm: false, captcha: false });
});

test("search plan, slugs, distance, cost helpers", () => {
  const plan = planQueries({ centerLabel: "Eastvale, CA", areas: ["Corona", "Norco"], industries: ["hvac", "roofing", "nope"] });
  assert.deepEqual(plan.map((p) => p.text), [
    "HVAC contractor in Eastvale, CA", "roofing contractor in Eastvale, CA",
    "HVAC contractor in Corona, CA", "roofing contractor in Corona, CA",
    "HVAC contractor in Norco, CA", "roofing contractor in Norco, CA",
  ]);
  assert.equal(slugify("Joe's Plumbing & Rooter, Inc."), "joes-plumbing-and-rooter-inc");
  assert.ok(Math.abs(distanceMiles(EASTVALE, { lat: 33.8753, lng: -117.5664 }) - 6.1) < 0.3, "Eastvale → Corona ≈ 6 mi");
  const prices = loadPriceTable({});
  assert.equal(claudeCost(prices, "claude-opus-5-5", { inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0 }), 6);
  assert.equal(smsSegments("a".repeat(160)), 1);
  assert.equal(smsSegments("a".repeat(161)), 2);
  assert.equal(smsSegments("Hi 👋"), 1);
});

// ---------------------------------------------------------------- full campaign against fake Google + fake websites

const place = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  displayName: { text: name },
  formattedAddress: `${id} Main St, Corona, CA 92880, USA`,
  location: { latitude: 33.88, longitude: -117.57 },
  nationalPhoneNumber: `(951) 555-${String(1000 + Number(id.replace(/\D/g, "") || 0)).slice(-4)}`,
  rating: 4.8,
  userRatingCount: 120,
  businessStatus: "OPERATIONAL",
  primaryType: "hvac_contractor",
  googleMapsUri: `https://maps.google.com/?cid=${id}`,
  ...over,
});

const NO_SOLICIT_SITE = `<html><body><h1>Valley Roofing</h1><p>No solicitors. No solicitation of any kind.</p><table width="600"></table></body></html>`;
const CAPTCHA_CONTACT = `<html><body><form><textarea></textarea><div class="g-recaptcha" data-sitekey="x"></div></form> owner@oldsite-hvac.com</body></html>`;
const OLD_HVAC = OLD_SITE.replace("joe@joesplumbing.com", "owner@oldsite-hvac.com").replace('href="/contact-us"', 'href="/contact"');

function fakeWorld() {
  const calls = { search: [] as string[], details: [] as string[], sites: [] as string[] };
  const SEARCH: Record<string, unknown[]> = {
    "HVAC contractor in Eastvale, CA": [
      place("p1", "Old Site HVAC", { websiteUri: "http://oldsite-hvac.com" }),
      place("p2", "No Website Heating & Air"),
      place("p3", "Roto-Rooter Plumbing", { websiteUri: "https://rotorooter.com/corona" }),
      place("p4", "Far Away Air", { location: { latitude: 34.9, longitude: -118.9 } }),
      place("p5", "Closed Cooling", { businessStatus: "CLOSED_PERMANENTLY" }),
      place("p6", "Modern HVAC Co", { websiteUri: "https://modern-hvac.com" }),
    ],
    "roofing contractor in Eastvale, CA": [
      place("p7", "Valley Roofing", { websiteUri: "http://valley-roofing.com" }),
      place("p8", "Tiny Roof Guy", { rating: 3.1, userRatingCount: 1, websiteUri: "https://tiny-roof.com" }),
      place("p9", "Old Site HVAC", { websiteUri: "http://oldsite-hvac.com" }), // same business again
    ],
  };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const json = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
    const html = (h: string, u = url) => {
      const r = new Response(h, { status: 200, headers: { "content-type": "text/html" } });
      Object.defineProperty(r, "url", { value: u });
      return r;
    };
    if (url.endsWith("places:searchText")) {
      const q = JSON.parse(String(init?.body)).textQuery as string;
      calls.search.push(q);
      return json({ places: SEARCH[q] ?? [] });
    }
    const m = /places\/([^/?]+)$/.exec(url);
    if (m) {
      calls.details.push(m[1]);
      return json({
        id: m[1],
        regularOpeningHours: { weekdayDescriptions: ["Monday: 7:00 AM – 6:00 PM"] },
        reviews: [{ rating: 5, text: { text: "Fixed our AC same day." }, authorAttribution: { displayName: "Maria Lopez" }, publishTime: "2026-11-30T10:00:00Z" }],
        photos: [{ name: `places/${m[1]}/photos/abc`, widthPx: 1600, heightPx: 900, authorAttributions: [{ displayName: "Owner", uri: null }] }],
        editorialSummary: { text: "Family-owned HVAC service." },
      });
    }
    calls.sites.push(url);
    if (url.startsWith("http://oldsite-hvac.com/contact")) return html(CAPTCHA_CONTACT);
    if (url.startsWith("http://oldsite-hvac.com")) return html(OLD_HVAC);
    if (url.startsWith("https://modern-hvac.com")) return html(MODERN_SITE);
    if (url.startsWith("http://valley-roofing.com")) return html(NO_SOLICIT_SITE);
    if (url.startsWith("https://tiny-roof.com")) return html(OLD_SITE.replace(/Owner: Joe Smith/, ""));
    throw new Error(`unexpected fetch ${url}`);
  }) as typeof fetch;

  const cfg = testConfig();
  const crm = new CRM(":memory:");
  const prices = loadPriceTable({});
  const places = new PlacesClient({
    apiKey: "test-key",
    fetchImpl,
    prices: { textSearch: prices.placesTextSearch, details: prices.placesDetails, photo: prices.placesPhoto },
    onUsage: (e) => crm.recordUsage(e),
  });
  let changed = 0;
  const runner = new CampaignRunner({ crm, cfg, places, fetchImpl, now: () => NOW, onLeadsChanged: () => changed++ });
  const newCampaign = (over: Partial<Parameters<CRM["createCampaign"]>[0]> = {}) =>
    crm.createCampaign({
      name: "Eastvale trades", centerLabel: "Eastvale, CA", centerLat: EASTVALE.lat, centerLng: EASTVALE.lng, radiusMiles: 25,
      areas: [], industries: ["hvac", "roofing"], targetCount: 20, maxSearchRequests: 60, maxCostUsd: 15, qualifyScore: 70, ...over,
    });
  return { crm, runner, calls, newCampaign, changed: () => changed };
}

test("campaign: qualifies real opportunities, excludes franchises / far / closed / strong / no-solicitation, saves API calls", async () => {
  const w = fakeWorld();
  const c = w.newCampaign();
  const done = await w.runner.run(c.id);
  assert.equal(done.status, "DONE");

  const byName = Object.fromEntries(w.crm.leadsForCampaign(c.id).map((l) => [l.businessName, l]));
  const oldSite = byName["Old Site HVAC"];
  assert.equal(oldSite.qualification, "QUALIFIED");
  assert.ok(oldSite.leadScore! >= 70, `old site ${oldSite.leadScore}`);
  assert.equal(oldSite.email, "owner@oldsite-hvac.com");
  assert.equal(oldSite.contactFormCaptcha, true, "contact form has a CAPTCHA");
  assert.equal(oldSite.sendByHand, false, "email is available");
  assert.equal(oldSite.category, "hvac");
  assert.equal(oldSite.slug, "old-site-hvac");
  assert.equal(oldSite.price?.tier, "ADVANCED", "HVAC with 120 reviews: established business");
  assert.equal(oldSite.reviews?.[0].firstName, "Maria");
  assert.equal(oldSite.hours?.[0], "Monday: 7:00 AM – 6:00 PM");
  assert.equal(oldSite.city, "Corona");
  assert.ok(oldSite.distanceMiles! > 5 && oldSite.distanceMiles! < 8);
  assert.equal(oldSite.scoreBreakdown!.total, oldSite.leadScore);

  const noSite = byName["No Website Heating & Air"];
  assert.equal(noSite.qualification, "QUALIFIED");
  assert.equal(noSite.scoreBreakdown!.websiteOpportunity, 30);
  assert.equal(noSite.sendByHand, true, "phone only → contact by hand");

  const reasons = Object.fromEntries(Object.values(byName).filter((l) => l.qualification === "EXCLUDED").map((l) => [l.businessName, l.exclusionReason]));
  assert.deepEqual(reasons, {
    "Roto-Rooter Plumbing": "franchise (roto-rooter)",
    "Far Away Air": "outside radius",
    "Closed Cooling": "permanently closed",
    "Modern HVAC Co": byName["Modern HVAC Co"].exclusionReason,
    "Valley Roofing": "site says no solicitation",
  });
  assert.match(byName["Modern HVAC Co"].exclusionReason!, /strong website/);
  assert.equal(byName["Valley Roofing"].noSolicitation, true);
  assert.equal(byName["Valley Roofing"].status, "skipped");

  assert.equal(byName["Tiny Roof Guy"].qualification, "BELOW_THRESHOLD");
  assert.ok(!w.calls.details.includes("p8"), "no paid details call for a lead that can't qualify");
  assert.ok(!w.calls.details.includes("p3") && !w.calls.details.includes("p4"), "no details for excluded leads");
  assert.equal(w.calls.sites.filter((u) => u.includes("rotorooter")).length, 0, "excluded before fetching their site");

  assert.equal(done.stats.qualified, 2);
  assert.equal(done.stats.searches, 2);
  assert.equal(done.stats.duplicates, 1, "p9 is the same business as p1 (same website)");
  const usage = w.crm.usageSummary({ campaignId: c.id });
  assert.deepEqual(usage.lines.map((l) => [l.operation, l.calls]).sort(), [["placeDetails", w.calls.details.length], ["searchText", 2]].sort());
  assert.ok(Math.abs(done.stats.costUsd - usage.totalUsd) < 1e-9 && usage.totalUsd > 0);
  assert.ok(w.changed() > 0);
});

test("campaign: never re-targets or re-pays for a business across campaigns; honours target and caps", async () => {
  const w = fakeWorld();
  await w.runner.run(w.newCampaign().id);
  const detailsBefore = w.calls.details.length;
  const second = await w.runner.run(w.newCampaign({ name: "again" }).id);
  assert.equal(second.stats.qualified, 0);
  assert.equal(second.stats.duplicates, second.stats.found, "every result is already known");
  assert.equal(w.calls.details.length, detailsBefore, "no new paid lookups");
  assert.equal(w.crm.leadsForCampaign(second.id).length, 0);

  const w2 = fakeWorld();
  const capped = await w2.runner.run(w2.newCampaign({ targetCount: 1 }).id);
  assert.equal(capped.stats.qualified, 1);
  assert.equal(capped.stats.searches, 1, "stopped as soon as the target was met");

  const w3 = fakeWorld();
  const limited = await w3.runner.run(w3.newCampaign({ maxSearchRequests: 1 }).id);
  assert.equal(limited.stats.searches, 1);
  assert.match(limited.stats.log.join("\n"), /search limit/);
});
