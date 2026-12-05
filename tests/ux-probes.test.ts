import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import type { Browser } from "playwright-core";
import { launchBrowser } from "../src/browser/resolver.js";
import { computeContrastRatio, alphaComposite } from "../src/ux/contrast.js";
import { runUxAudit } from "../src/ux/runner.js";

const TMP_DIR = path.resolve("tests/.test-output/ux-probes");

describe("UX Module Phase 1 Probes (TDD)", () => {
  let browser: Browser;

  beforeAll(async () => {
    fs.mkdirSync(TMP_DIR, { recursive: true });
    browser = await launchBrowser();
  });

  afterAll(async () => {
    if (browser) await browser.close().catch(() => {});
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("computes WCAG contrast ratio accurately with colorjs.io and alpha compositing", () => {
    // Pure black on white -> 21:1
    const bw = computeContrastRatio({ r: 0, g: 0, b: 0, a: 1 }, { r: 255, g: 255, b: 255, a: 1 });
    expect(bw).toBeCloseTo(21, 1);

    // Light gray #999 on white -> ~2.85:1 (fails 4.5:1)
    const low = computeContrastRatio({ r: 153, g: 153, b: 153, a: 1 }, { r: 255, g: 255, b: 255, a: 1 });
    expect(low).toBeLessThan(3.0);

    // Semi-transparent black (0.5) over white -> #808080 (~3.95:1)
    const composited = alphaComposite({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 255, g: 255, b: 255, a: 1 });
    const mid = computeContrastRatio(composited, { r: 255, g: 255, b: 255, a: 1 });
    expect(mid).toBeGreaterThan(3.5);
    expect(mid).toBeLessThan(4.5);
  });

  it("detects contrast, small-text, tap targets, missing names, placeholder-only labels, and heading-order", async () => {
    const htmlPath = path.join(TMP_DIR, "a11y-targets.html");
    fs.writeFileSync(
      htmlPath,
      `<!doctype html>
      <html lang="en" dir="ltr">
      <head><style>
        body { margin: 0; background: #ffffff; font-family: sans-serif; }
        .pale { color: #b0b0b0; font-size: 14px; }
        .tiny { color: #111111; font-size: 10px; }
        .tiny-btn { width: 18px; height: 18px; padding: 0; border: 0; background: #1d4ed8; color: #fff; }
        input { font-size: 14px; }
      </style></head>
      <body>
        <h1>Title</h1>
        <h3>Skipped H2</h3>
        <p class="pale">Low contrast text</p>
        <p class="tiny">Too small text</p>
        <button class="tiny-btn" aria-label="Close">x</button>
        <button id="icon-only" style="width:44px;height:44px;"></button>
        <input type="text" placeholder="Enter your name" />
      </body>
      </html>`,
      "utf8"
    );

    const result = await runUxAudit(
      {
        targetUrl: htmlPath,
        expectedDir: "ltr",
        viewports: [{ width: 390, height: 844 }],
        cdpInspect: false,
      },
      browser
    );

    const rules = new Set(result.findings.map((f) => f.rule));
    expect(rules.has("contrast-text")).toBe(true);
    expect(rules.has("small-text")).toBe(true);
    expect(rules.has("input-zoom")).toBe(true);
    expect(rules.has("target-small")).toBe(true);
    expect(rules.has("name-missing")).toBe(true);
    expect(rules.has("label-placeholder")).toBe(true);
    expect(rules.has("heading-order")).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.findings[0].fingerprint).toMatch(/^[0-9a-f]{16}$/);
    expect(result.findings[0].id).toBe("F-01");
  });

  it("detects control-obscured (backdrop covering target) and focus-outline-removed", async () => {
    const htmlPath = path.join(TMP_DIR, "obscured.html");
    fs.writeFileSync(
      htmlPath,
      `<!doctype html>
      <html lang="en" dir="ltr">
      <head><style>
        body { margin: 0; }
        button:focus { outline: none; }
        #target-btn { position: relative; z-index: 10; margin: 40px; width: 120px; height: 44px; }
        .backdrop { position: fixed; inset: 0; z-index: 70; background: rgba(0,0,0,0.6); }
      </style></head>
      <body>
        <button id="target-btn" data-tour="dashboard">Dashboard</button>
        <div class="backdrop" role="dialog" aria-label="Tour"></div>
      </body>
      </html>`,
      "utf8"
    );

    const result = await runUxAudit(
      {
        targetUrl: htmlPath,
        expectedDir: "ltr",
        viewports: [{ width: 1280, height: 800 }],
        cdpInspect: false,
      },
      browser
    );

    const rules = new Set(result.findings.map((f) => f.rule));
    expect(rules.has("control-obscured")).toBe(true);
    expect(rules.has("focus-outline-removed")).toBe(true);
  });

  it("detects RTL/Bidi mismatches (dir=ltr on Persian text) and text-clipped", async () => {
    const htmlPath = path.join(TMP_DIR, "rtl-clipped.html");
    fs.writeFileSync(
      htmlPath,
      `<!doctype html>
      <html lang="fa" dir="rtl">
      <head><style>
        body { margin: 0; font-family: sans-serif; }
        .ltr-box { dir: ltr; text-align: left; }
        .clipped { width: 60px; overflow: hidden; white-space: nowrap; }
      </style></head>
      <body>
        <div id="bad-bidi" dir="ltr" style="text-align:left">ارزش کل: ۱۲۰,۰۰۰ تومان</div>
        <div id="clipped-label" class="clipped">این یک متن بسیار طولانی است که بریده می‌شود</div>
      </body>
      </html>`,
      "utf8"
    );

    const result = await runUxAudit(
      {
        targetUrl: htmlPath,
        expectedDir: "rtl",
        viewports: [{ width: 1280, height: 800 }],
        cdpInspect: false,
      },
      browser
    );

    const rules = new Set(result.findings.map((f) => f.rule));
    expect(rules.has("rtl-bidi-mismatch")).toBe(true);
    expect(rules.has("text-clipped")).toBe(true);
  });

  it("composes runDomLayoutLint without duplicating checks and passes clean pages", async () => {
    const htmlPath = path.join(TMP_DIR, "clean.html");
    fs.writeFileSync(
      htmlPath,
      `<!doctype html>
      <html lang="fa" dir="rtl">
      <head><style>
        body { margin: 0; padding: 24px; background: #ffffff; color: #111827; font-family: sans-serif; }
        h1 { font-size: 24px; margin: 0 0 16px; }
        label { display: block; margin-bottom: 6px; font-size: 14px; }
        input { font-size: 16px; padding: 8px 12px; border: 1px solid #4b5563; min-height: 44px; }
        button { margin-top: 12px; min-width: 120px; min-height: 44px; background: #1d4ed8; color: #ffffff; border: 0; }
        button:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 2px; }
      </style></head>
      <body>
        <main>
          <h1>ایجاد سرنخ جدید</h1>
          <label for="lead-name">نام سرنخ</label>
          <input id="lead-name" type="text" />
          <button type="submit">ذخیره</button>
        </main>
      </body>
      </html>`,
      "utf8"
    );

    const result = await runUxAudit(
      {
        targetUrl: htmlPath,
        expectedDir: "rtl",
        viewports: [{ width: 1280, height: 800 }],
        cdpInspect: false,
      },
      browser
    );

    expect(result.ok).toBe(true);
    expect(result.counts.critical).toBe(0);
    expect(result.counts.blocker).toBe(0);
    expect(result.score).toBeGreaterThanOrEqual(90);
    expect(result.trimmed).toBeDefined();
  });
});
