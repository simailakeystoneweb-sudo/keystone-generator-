import { hostOf } from "../crm/db.js";

/**
 * Major franchises and national chains in the target trades. Manufacturer names
 * (Carrier, Trane, Lennox) are deliberately absent: independent dealers use them.
 * Not exhaustive: the runner also flags names that show up at several locations
 * and websites with per-location franchise pages.
 */
const KNOWN_FRANCHISES = [
  // plumbing / HVAC / electrical
  "roto-rooter", "mr. rooter", "mr rooter", "benjamin franklin plumbing", "rescue rooter", "one hour heating", "one hour air",
  "aire serv", "service experts", "mister sparky", "mr. electric", "mr electric", "ars rescue rooter", "ars®",
  "goettl", "horizon services", "bill howe", "len the plumber", "abc home", "hiller", "service champions",
  "the cooling company", "precision garage door", "mr. handyman", "mr handyman", "ace hardware home services", "home depot",
  "lowe's", "sears home", "servpro", "servicemaster", "puroclean", "angi", "homeadvisor",
  // roofing / contractors
  "sunrun", "tesla energy", "power home remodeling", "re-bath", "bath fitter", "five star painting",
  "certapro", "dreamstyle", "renewal by andersen", "leaffilter", "window world",
  // landscaping
  "brightview", "trugreen", "lawn doctor", "the grounds guys", "weed man", "u.s. lawns", "us lawns", "yardmasters",
  // auto detailing
  "ziebart", "tint world", "detail garage", "spiffy", "chemical guys", "ding king", "maaco", "meineke",
  "midas", "jiffy lube", "valvoline", "take 5", "mister car wash", "quick quack",
];

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9.&'®\s-]/g, " ").replace(/\s+/g, " ").trim();

/** Name of a known franchise in `businessName`, if any. */
export function knownFranchise(businessName: string): string | null {
  const n = ` ${normalize(businessName)} `;
  return KNOWN_FRANCHISES.find((f) => n.includes(` ${f} `) || n.startsWith(` ${f}`)) ?? null;
}

/** Websites that are a franchise's per-location page (e.g. brand.com/locations/corona). */
export function looksLikeFranchiseLocationPage(website: string | null | undefined): boolean {
  if (!website) return false;
  try {
    const u = new URL(/^https?:/i.test(website) ? website : `https://${website}`);
    return /\/(locations?|find-a-location|service-areas?\/[a-z-]+\/?$|franchise|ca\/[a-z-]+)/i.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * Tracks names and domains seen in one campaign so a brand with 3+ listings across
 * the area (a chain or multi-location franchise) can be excluded.
 */
export class ChainDetector {
  private names = new Map<string, number>();
  private domains = new Map<string, number>();

  constructor(private threshold = 3) {}

  private nameKey(name: string): string {
    return normalize(name)
      .replace(/\b(inc|llc|co|corp|company|services?|of|the)\b\.?/g, "")
      .replace(/\b(corona|norco|chino hills|chino|ontario|rancho cucamonga|riverside|eastvale|jurupa valley|fontana|upland|pomona)\b/g, "")
      .replace(/[\s.-]+/g, " ")
      .trim();
  }

  observe(name: string, website: string | null | undefined): void {
    const k = this.nameKey(name);
    if (k) this.names.set(k, (this.names.get(k) ?? 0) + 1);
    const d = website ? hostOf(website) : null;
    if (d) this.domains.set(d, (this.domains.get(d) ?? 0) + 1);
  }

  isChain(name: string, website: string | null | undefined): boolean {
    const d = website ? hostOf(website) : null;
    return (this.names.get(this.nameKey(name)) ?? 0) >= this.threshold || (d !== null && (this.domains.get(d) ?? 0) >= this.threshold);
  }
}
