/**
 * Final pass over a generated preview page. Whatever the model wrote, the page that
 * gets saved and deployed:
 *  - has no scripts, event handlers, frames, forms, external stylesheets or fonts;
 *  - only shows images we supplied (their own logo/photos, downloaded next to the page);
 *  - only links to tel:/mailto:/sms:, Google Maps, their current website and Keystone;
 *  - carries noindex/nofollow, a strict Content-Security-Policy, an "unofficial concept"
 *    banner at the top and the Keystone attribution in the footer;
 *  - has LocalBusiness structured data built only from verified facts.
 */
export interface PreviewContext {
  businessName: string;
  agencyName: string;
  agencyUrl: string;
  designerName: string;
  /** Image file names written next to index.html. */
  allowedImages: string[];
  /** The business's current website (links to it are kept). */
  currentWebsite: string | null;
  structuredData: Record<string, unknown>;
}

export const PREVIEW_CSP =
  "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
/** Browsers ignore frame-ancestors in a <meta> tag; it's sent as a header instead (server + Netlify _headers). */
const PREVIEW_CSP_META = PREVIEW_CSP.replace(/;\s*frame-ancestors[^;]*/, "");

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function hostOf(u: string): string | null {
  try {
    return new URL(u).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}

function allowedLink(href: string, ctx: PreviewContext): boolean {
  const h = href.trim();
  if (/^(tel|mailto|sms):/i.test(h) || h.startsWith("#")) return true;
  if (!/^https?:\/\//i.test(h)) return false;
  const host = hostOf(h);
  if (!host) return false;
  const maps = /^(google\.[a-z.]+|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl)$/.test(host) && /maps|goo\.gl/.test(h);
  return maps || host === hostOf(ctx.agencyUrl) || (ctx.currentWebsite !== null && host === hostOf(ctx.currentWebsite));
}

export function sanitizePreviewHtml(input: string, ctx: PreviewContext): string {
  let h = input;
  // Pull the document out of any surrounding prose or code fences.
  const doc = /<!doctype html[\s\S]*<\/html>/i.exec(h) ?? /<html[\s\S]*<\/html>/i.exec(h);
  if (doc) h = doc[0];

  // Active content and things that could load or send anything.
  h = h.replace(/<script\b[\s\S]*?<\/script\s*>/gi, "").replace(/<script\b[^>]*>/gi, "");
  h = h.replace(/<(iframe|object|embed|applet|frame|frameset|portal)\b[\s\S]*?<\/\1\s*>/gi, "").replace(/<(iframe|object|embed|applet|frame|frameset|portal|base)\b[^>]*>/gi, "");
  h = h.replace(/<link\b[^>]*>/gi, "");
  h = h.replace(/<meta\b[^>]*(http-equiv|name=["']?(robots|googlebot))[^>]*>/gi, "");
  h = h.replace(/<\/?form\b[^>]*>/gi, "");
  h = h.replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  h = h.replace(/\s+(srcdoc|formaction|xlink:href)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  const allowed = new Set(ctx.allowedImages);
  h = h.replace(/@import[^;]+;?/gi, "").replace(/url\(\s*(['"]?)([^)'"]*)\1\s*\)/gi, (m, _q: string, u: string) =>
    /^data:image\//i.test(u) || allowed.has(u.replace(/^\.\//, "")) ? m : "none",
  );
  h = h.replace(/expression\s*\(/gi, "(");

  // Images: only the files we downloaded for this site.
  h = h.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1] ?? "";
    return allowed.has(src.replace(/^\.\//, "")) ? tag.replace(/\ssrcset\s*=\s*("[^"]*"|'[^']*')/gi, "") : "";
  });
  h = h.replace(/<(source|picture|video|audio|track)\b[^>]*>/gi, "").replace(/<\/(picture|video|audio)>/gi, "");

  // Links: phone/email/maps/their site/Keystone only; anything else keeps its text but loses the link.
  h = h.replace(/<a\b([^>]*)>/gi, (tag, attrs: string) => {
    const href = /\bhref\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1];
    if (!href || !allowedLink(href, ctx)) return "<a>";
    const external = /^https?:/i.test(href);
    return `<a href="${esc(href)}"${external ? ' rel="nofollow noopener" target="_blank"' : ""}${/\bclass=/.test(attrs) ? " " + (/\bclass\s*=\s*("[^"]*"|'[^']*')/i.exec(attrs)?.[0] ?? "") : ""}>`;
  });

  // Make sure the document skeleton exists.
  if (!/<html\b/i.test(h)) h = `<html lang="en"><head></head><body>${h}</body></html>`;
  if (!/<head\b/i.test(h)) h = h.replace(/<html\b[^>]*>/i, (m) => `${m}<head></head>`);
  if (!/<body\b/i.test(h)) h = h.replace(/<\/head>/i, "</head><body>").replace(/<\/html>/i, "</body></html>");
  if (!/^<!doctype html>/i.test(h.trim())) h = `<!doctype html>\n${h.trim()}`;

  const name = esc(ctx.businessName);
  const head =
    `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex, nofollow"><meta name="googlebot" content="noindex, nofollow">` +
    `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP_META}">` +
    `<script type="application/ld+json">${JSON.stringify(ctx.structuredData).replace(/</g, "\\u003c")}</script>` +
    `<style>.ks-preview-banner{font:13px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#111827;color:#f9fafb;text-align:center;padding:8px 14px;position:relative;z-index:2147483647}` +
    `.ks-preview-banner a{color:#93c5fd}.ks-preview-credit{font:12px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;text-align:center;padding:14px;background:#f3f4f6;color:#374151}.ks-preview-credit a{color:#1d4ed8}</style>`;
  h = h.replace(/<meta\s+charset[^>]*>/gi, "").replace(/<meta\s+name=["']viewport["'][^>]*>/gi, "");
  h = h.replace(/<head\b[^>]*>/i, (m) => `${m}${head}`);

  const banner =
    `<div class="ks-preview-banner" role="note">Unofficial concept preview created by <a href="${esc(ctx.agencyUrl)}" rel="nofollow noopener" target="_blank">${esc(ctx.agencyName)}</a> for ${name}. ` +
    `This is not ${name}'s official website.</div>`;
  const credit = `<div class="ks-preview-credit">Preview built for ${name} by ${esc(ctx.designerName)}, <a href="${esc(ctx.agencyUrl)}" rel="nofollow noopener" target="_blank">${esc(ctx.agencyName)}</a>. Unofficial concept — not affiliated with or endorsed by ${name}.</div>`;
  h = h.replace(/<body\b[^>]*>/i, (m) => `${m}${banner}`);
  h = h.replace(/<\/body>/i, `${credit}</body>`);
  return h;
}

/** LocalBusiness structured data from verified facts only (no ratings, prices or claims). */
export function localBusinessSchema(f: {
  name: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  mapsUrl: string | null;
  city: string | null;
}): Record<string, unknown> {
  const parts = /^(.*?),\s*([^,]+),\s*([A-Z]{2})\s+(\d{5})/.exec(f.address ?? "");
  return {
    "@context": "https://schema.org",
    "@type": "LocalBusiness",
    name: f.name,
    ...(f.phone ? { telephone: f.phone } : {}),
    ...(f.email ? { email: f.email } : {}),
    ...(f.website ? { url: f.website } : {}),
    ...(f.mapsUrl ? { hasMap: f.mapsUrl } : {}),
    ...(parts
      ? { address: { "@type": "PostalAddress", streetAddress: parts[1], addressLocality: parts[2], addressRegion: parts[3], postalCode: parts[4], addressCountry: "US" } }
      : f.city
        ? { areaServed: f.city }
        : {}),
  };
}
