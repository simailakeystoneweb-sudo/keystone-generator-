/**
 * API usage and estimated cost. Every paid call (Google Places, Claude, Twilio, Resend,
 * Hunter) is recorded in the api_usage table so the dashboard can show spend per
 * campaign and per provider. Prices are ESTIMATES with env overrides — check your own
 * Google Cloud / Anthropic / Twilio billing pages for your actual rates and free tiers.
 */
export type UsageProvider = "GOOGLE_PLACES" | "ANTHROPIC" | "NETLIFY" | "RESEND" | "TWILIO" | "HUNTER";

export interface UsageEvent {
  provider: UsageProvider;
  operation: string;
  /** Requests, messages or photos (1 per call unless stated). */
  units?: number;
  inputTokens?: number;
  outputTokens?: number;
  costUsd: number;
  campaignId?: number | null;
  leadId?: number | null;
  meta?: Record<string, unknown>;
}

export interface PriceTable {
  /** USD per request. */
  placesTextSearch: number;
  placesDetails: number;
  placesPhoto: number;
  twilioSmsSegment: number;
  resendEmail: number;
  hunterSearch: number;
  /** USD per million tokens, by model id. */
  claude: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }>;
}

const num = (env: NodeJS.ProcessEnv, k: string, d: number) => {
  const v = Number(env[k]);
  return env[k] !== undefined && env[k] !== "" && Number.isFinite(v) ? v : d;
};

export function loadPriceTable(env: NodeJS.ProcessEnv = process.env): PriceTable {
  return {
    // Google Places API (New), per request, list price before any monthly free usage.
    placesTextSearch: num(env, "PRICE_PLACES_TEXT_SEARCH", 0.035),
    placesDetails: num(env, "PRICE_PLACES_DETAILS", 0.025),
    placesPhoto: num(env, "PRICE_PLACES_PHOTO", 0.007),
    twilioSmsSegment: num(env, "PRICE_TWILIO_SMS_SEGMENT", 0.011),
    resendEmail: num(env, "PRICE_RESEND_EMAIL", 0),
    hunterSearch: num(env, "PRICE_HUNTER_SEARCH", 0),
    claude: {
      "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
      "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
      "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    },
  };
}

export function claudeCost(prices: PriceTable, model: string, u: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }): number {
  const p = prices.claude[model] ?? Object.entries(prices.claude).find(([id]) => model.startsWith(id))?.[1] ?? prices.claude["claude-opus-5-5"];
  return (u.inputTokens * p.input + u.outputTokens * p.output + u.cacheReadTokens * p.cacheRead + u.cacheWriteTokens * p.cacheWrite) / 1_000_000;
}

/** GSM-7 messages are 160 chars per single segment / 153 per concatenated segment; anything else 70 / 67. */
export function smsSegments(body: string): number {
  // eslint-disable-next-line no-control-regex
  const gsm = /^[\u0000-\u007f£¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ¡ÄÖÑÜ§¿äöñüà€^{}\\[~\]|]*$/.test(body);
  const [single, multi] = gsm ? [160, 153] : [70, 67];
  return body.length <= single ? 1 : Math.ceil(body.length / multi);
}
