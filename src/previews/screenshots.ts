/**
 * Desktop (1366×900) and phone (390×844) screenshots with Playwright, plus quick
 * real-browser checks that a plain HTTP fetch can't do: sideways scrolling on a phone,
 * time to first paint and broken images. Optional: without Playwright's Chromium
 * installed (`npx playwright install chromium`) this reports why and returns nothing.
 */
import { mkdirSync } from "node:fs";
import path from "node:path";

export interface ShotResult {
  desktop: string;
  mobile: string;
  /** Page is wider than the phone screen (scrolls sideways). */
  horizontalOverflow: boolean;
  firstPaintMs: number | null;
  brokenImages: number;
}

export const VIEWPORTS = { desktop: { width: 1366, height: 900 }, mobile: { width: 390, height: 844 } } as const;

type Browser = { newPage(o: object): Promise<Page>; close(): Promise<void> };
type Page = {
  goto(url: string, o: object): Promise<unknown>;
  waitForTimeout(ms: number): Promise<void>;
  screenshot(o: object): Promise<unknown>;
  evaluate<T>(fn: () => T): Promise<T>;
  close(): Promise<void>;
};

export class Screenshotter {
  private browser: Promise<Browser> | null = null;

  constructor(private shotsDir: string, private executablePath?: string) {}

  private async launch(): Promise<Browser> {
    this.browser ??= (async () => {
      let pw: { chromium: { launch(o: object): Promise<Browser> } };
      try {
        pw = (await import("playwright")) as unknown as typeof pw;
      } catch {
        throw new Error("Playwright isn't installed (npm install, then npx playwright install chromium)");
      }
      return pw.chromium.launch({ headless: true, ...(this.executablePath ? { executablePath: this.executablePath } : {}) });
    })();
    return this.browser;
  }

  /** Screenshot `url` at desktop and phone size into shots/{name}-desktop.png / -mobile.png. */
  async capture(url: string, name: string, opts: { fullPage?: boolean; timeoutMs?: number } = {}): Promise<ShotResult> {
    mkdirSync(this.shotsDir, { recursive: true });
    const browser = await this.launch();
    const out = { desktop: path.join(this.shotsDir, `${name}-desktop.png`), mobile: path.join(this.shotsDir, `${name}-mobile.png`) };
    let horizontalOverflow = false;
    let firstPaintMs: number | null = null;
    let brokenImages = 0;
    for (const kind of ["desktop", "mobile"] as const) {
      const page = await browser.newPage({ viewport: VIEWPORTS[kind], ...(kind === "mobile" ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) });
      try {
        await page.goto(url, { waitUntil: "load", timeout: opts.timeoutMs ?? 25_000 });
        await page.waitForTimeout(800);
        if (kind === "mobile") {
          const m = await page.evaluate(() => ({
            overflow: document.documentElement.scrollWidth > window.innerWidth + 2,
            fp: (performance.getEntriesByType("paint").find((e) => e.name === "first-contentful-paint")?.startTime ?? null) as number | null,
            broken: [...document.images].filter((i) => i.complete && i.naturalWidth === 0).length,
          }));
          horizontalOverflow = m.overflow;
          firstPaintMs = m.fp == null ? null : Math.round(m.fp);
          brokenImages = m.broken;
        }
        await page.screenshot({ path: out[kind], fullPage: opts.fullPage ?? false });
      } finally {
        await page.close();
      }
    }
    return { ...out, horizontalOverflow, firstPaintMs, brokenImages };
  }

  async close(): Promise<void> {
    if (this.browser) await (await this.browser.catch(() => null))?.close();
    this.browser = null;
  }
}
