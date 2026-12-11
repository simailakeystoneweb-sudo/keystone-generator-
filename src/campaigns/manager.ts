import type { Config } from "../config.js";
import type { CRM } from "../crm/db.js";
import type { Campaign } from "../types.js";
import { INDUSTRY_KEYS, isIndustryKey } from "./industries.js";
import type { PlacesClient } from "./places.js";
import { CampaignRunner, type RunnerDeps } from "./runner.js";

export interface NewCampaignInput {
  name?: string;
  centerLabel: string;
  radiusMiles?: number;
  areas?: string[];
  industries?: string[];
  targetCount?: number;
  maxSearchRequests?: number;
  maxCostUsd?: number;
  qualifyScore?: number;
}

/** Creates campaigns and runs them in the background (one at a time per campaign), with stop support. */
export class CampaignManager {
  private running = new Map<number, { controller: AbortController; done: Promise<unknown> }>();

  constructor(
    private crm: CRM,
    private cfg: Config,
    private places: PlacesClient | null,
    private extra: Pick<RunnerDeps, "fetchImpl" | "now" | "screenshotSite" | "onLeadsChanged"> = {},
  ) {}

  get configured(): boolean {
    return this.places !== null;
  }

  create(input: NewCampaignInput): Campaign {
    const d = this.cfg.campaigns;
    const clampInt = (v: number | undefined, def: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(Number.isFinite(v) ? (v as number) : def)));
    const industries = (input.industries?.length ? input.industries : [...INDUSTRY_KEYS]).filter(isIndustryKey);
    if (!industries.length) throw new Error(`industries must be some of: ${INDUSTRY_KEYS.join(", ")}`);
    const centerLabel = input.centerLabel.trim();
    if (!centerLabel) throw new Error("centerLabel (city) is required");
    return this.crm.createCampaign({
      name: input.name?.trim() || `${centerLabel} — ${industries.length} trades`,
      centerLabel,
      radiusMiles: clampInt(input.radiusMiles, d.radiusMiles, 1, 30), // Places location bias tops out at 50 km
      areas: (input.areas ?? []).map((a) => a.trim()).filter(Boolean).slice(0, 25),
      industries,
      targetCount: clampInt(input.targetCount, d.targetCount, 1, 500),
      maxSearchRequests: clampInt(input.maxSearchRequests, d.maxSearchRequests, 1, 1000),
      maxCostUsd: Math.min(500, Math.max(0.5, Number(input.maxCostUsd ?? d.maxCostUsd) || d.maxCostUsd)),
      qualifyScore: clampInt(input.qualifyScore, d.qualifyScore, 1, 100),
    });
  }

  isRunning(id: number): boolean {
    return this.running.has(id);
  }

  /** Start (or resume) a campaign in the background. Returns immediately. */
  start(id: number): Campaign {
    if (!this.places) throw new Error("GOOGLE_PLACES_API_KEY is not set");
    const c = this.crm.getCampaign(id);
    if (!c) throw new Error(`campaign ${id} not found`);
    if (this.running.has(id)) return c;
    const controller = new AbortController();
    const runner = new CampaignRunner({ crm: this.crm, cfg: this.cfg, places: this.places, ...this.extra });
    const done = runner
      .run(id, controller.signal)
      .catch((err) => console.error(`[campaign ${id}]`, err instanceof Error ? err.message : err))
      .finally(() => this.running.delete(id));
    this.running.set(id, { controller, done });
    return this.crm.getCampaign(id)!;
  }

  /** Run to completion (CLI). */
  async runNow(id: number): Promise<Campaign> {
    this.start(id);
    await this.running.get(id)?.done;
    return this.crm.getCampaign(id)!;
  }

  stop(id: number): void {
    this.running.get(id)?.controller.abort();
  }
}
