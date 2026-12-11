/**
 * Target industries. `query` is what we search Google Places for; the weights feed
 * the 100-point lead score (purchasing ability and recurring-maintenance potential).
 */
export interface Industry {
  key: IndustryKey;
  label: string;
  query: string;
  /** 0–10: typical ticket size / marketing budget for a website project. */
  purchasingWeight: number;
  /** 0–7: how much a site in this trade needs ongoing updates (seasonal offers, galleries, booking). */
  recurringWeight: number;
  /** Website tier this trade usually needs (see pricing.ts). */
  defaultTier: "BASIC" | "PROFESSIONAL" | "ADVANCED";
}

export const INDUSTRY_KEYS = ["hvac", "plumbing", "roofing", "landscaping", "general_contractor", "auto_detailing", "electrical"] as const;
export type IndustryKey = (typeof INDUSTRY_KEYS)[number];

export const INDUSTRIES: Record<IndustryKey, Industry> = {
  hvac: { key: "hvac", label: "HVAC", query: "HVAC contractor", purchasingWeight: 10, recurringWeight: 7, defaultTier: "PROFESSIONAL" },
  plumbing: { key: "plumbing", label: "Plumbing", query: "plumber", purchasingWeight: 9, recurringWeight: 6, defaultTier: "PROFESSIONAL" },
  roofing: { key: "roofing", label: "Roofing", query: "roofing contractor", purchasingWeight: 10, recurringWeight: 5, defaultTier: "PROFESSIONAL" },
  landscaping: { key: "landscaping", label: "Landscaping", query: "landscaping company", purchasingWeight: 7, recurringWeight: 7, defaultTier: "BASIC" },
  general_contractor: { key: "general_contractor", label: "General contractor", query: "general contractor", purchasingWeight: 10, recurringWeight: 5, defaultTier: "ADVANCED" },
  auto_detailing: { key: "auto_detailing", label: "Auto detailing", query: "auto detailing", purchasingWeight: 6, recurringWeight: 7, defaultTier: "BASIC" },
  electrical: { key: "electrical", label: "Electrical", query: "electrician", purchasingWeight: 9, recurringWeight: 6, defaultTier: "PROFESSIONAL" },
};

export function isIndustryKey(v: string): v is IndustryKey {
  return (INDUSTRY_KEYS as readonly string[]).includes(v);
}
