import type { Config } from "../../config.js";
import { localParts } from "../../rules.js";
import type { Lead } from "../../types.js";
import { toE164 } from "./phone.js";

/** Main time zone per US state (split states use the zone most of the state is in). */
const STATE_TZ: Record<string, string> = {
  AL: "America/Chicago", AK: "America/Anchorage", AZ: "America/Phoenix", AR: "America/Chicago", CA: "America/Los_Angeles",
  CO: "America/Denver", CT: "America/New_York", DE: "America/New_York", DC: "America/New_York", FL: "America/New_York",
  GA: "America/New_York", HI: "Pacific/Honolulu", ID: "America/Boise", IL: "America/Chicago", IN: "America/Indiana/Indianapolis",
  IA: "America/Chicago", KS: "America/Chicago", KY: "America/New_York", LA: "America/Chicago", ME: "America/New_York",
  MD: "America/New_York", MA: "America/New_York", MI: "America/Detroit", MN: "America/Chicago", MS: "America/Chicago",
  MO: "America/Chicago", MT: "America/Denver", NE: "America/Chicago", NV: "America/Los_Angeles", NH: "America/New_York",
  NJ: "America/New_York", NM: "America/Denver", NY: "America/New_York", NC: "America/New_York", ND: "America/Chicago",
  OH: "America/New_York", OK: "America/Chicago", OR: "America/Los_Angeles", PA: "America/New_York", RI: "America/New_York",
  SC: "America/New_York", SD: "America/Chicago", TN: "America/Chicago", TX: "America/Chicago", UT: "America/Denver",
  VT: "America/New_York", VA: "America/New_York", WA: "America/Los_Angeles", WV: "America/New_York", WI: "America/Chicago",
  WY: "America/Denver", PR: "America/Puerto_Rico",
};

/** "1234 Main St, Corona, CA 92880, USA" → "CA". */
export function stateFromAddress(address: string | null | undefined): string | null {
  const m = /,\s*([A-Z]{2})\s+\d{5}(?:-\d{4})?\b/.exec(address ?? "");
  return m && STATE_TZ[m[1]] ? m[1] : null;
}

/**
 * Time zones to check quiet hours in. TCPA quiet hours (no texts before 8am or after
 * 9pm) are in the *recipient's* local time, so we use the lead's state when its address
 * has one. A US number with no address gets both coasts, which only allows the hours
 * that are acceptable everywhere in the continental US.
 */
export function recipientTimezones(lead: Pick<Lead, "address" | "phone">, cfg: Config): string[] {
  const state = stateFromAddress(lead.address);
  if (state) return [STATE_TZ[state]];
  if (toE164(lead.phone)?.startsWith("+1")) return ["America/New_York", "America/Los_Angeles"];
  return [cfg.rules.timezone];
}

export function inQuietHoursFor(now: Date, cfg: Config, zones: string[]): string | null {
  const { smsQuietHoursStart: start, smsQuietHoursEnd: end } = cfg;
  if (start === end) return null;
  for (const tz of zones) {
    const { hour } = localParts(now, tz);
    const quiet = start > end ? hour >= start || hour < end : hour >= start && hour < end;
    if (quiet) return tz;
  }
  return null;
}
