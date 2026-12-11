/**
 * Brand cues from a business's current homepage: colours, logo, photos and their own
 * wording. Everything here is taken from their site — never invented.
 */
export interface BrandCues {
  colors: string[];
  logoUrl: string | null;
  imageUrls: string[];
  /** Visible text from their pages (their own words), trimmed. */
  text: string;
}

const HEX = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi;
const NEUTRAL = /^#(?:fff(?:fff)?|000(?:000)?|f{1,2}[0-9a-f]{0,4}|eee(?:eee)?|ddd(?:ddd)?|ccc(?:ccc)?|333(?:333)?|222(?:222)?|111(?:111)?|444(?:444)?|555(?:555)?|666(?:666)?|777(?:777)?|888(?:888)?|999(?:999)?|aaa(?:aaa)?|bbb(?:bbb)?)$/i;

function expand(hex: string): string {
  const h = hex.toLowerCase();
  return h.length === 4 ? `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}` : h;
}

/** Saturation-ish: max-min of RGB. Greys score ~0. */
function chroma(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  return Math.max(r, g, b) - Math.min(r, g, b);
}

export function extractBrand(html: string, pageUrl: string): BrandCues {
  // Colours: theme-color first, then the most frequent non-grey hex colours in CSS.
  const counts = new Map<string, number>();
  const theme = /<meta[^>]+name=["']theme-color["'][^>]+content=["'](#[0-9a-f]{3,6})["']/i.exec(html)?.[1];
  const css = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join("\n") + [...html.matchAll(/style=["']([^"']*)["']/gi)].map((m) => m[1]).join(";");
  for (const m of css.matchAll(HEX)) {
    const c = expand(m[0]);
    if (!NEUTRAL.test(c) && chroma(c) > 40) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const colors = [...(theme ? [expand(theme)] : []), ...[...counts.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c)]
    .filter((c, i, a) => a.indexOf(c) === i)
    .slice(0, 4);

  const abs = (src: string) => {
    try {
      return new URL(src, pageUrl).href;
    } catch {
      return null;
    }
  };
  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const srcOf = (tag: string) => /\bsrc=["']([^"']+)["']/i.exec(tag)?.[1] ?? null;
  const logoTag = imgs.find((t) => /logo/i.test(t));
  const logoUrl = (logoTag && srcOf(logoTag) ? abs(srcOf(logoTag)!) : null) ?? null;
  const imageUrls = imgs
    .filter((t) => t !== logoTag && !/(icon|sprite|pixel|spacer|badge|seal|bbb|yelp|facebook|google|map)/i.test(t))
    .filter((t) => {
      const w = Number(/\bwidth=["']?(\d+)/i.exec(t)?.[1] ?? 0);
      return w === 0 || w >= 300; // skip thumbnails when size is known
    })
    .map(srcOf)
    .filter((s): s is string => Boolean(s) && !/^data:/i.test(s!) && /\.(jpe?g|png|webp)(\?|$)/i.test(s!))
    .map(abs)
    .filter((u): u is string => Boolean(u))
    .filter((u, i, a) => a.indexOf(u) === i)
    .slice(0, 6);

  const text = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<(nav|footer)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 5000);
  return { colors, logoUrl, imageUrls, text };
}
