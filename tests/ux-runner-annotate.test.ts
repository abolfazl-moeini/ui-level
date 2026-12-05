import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { Browser } from "playwright-core";
import { launchBrowser } from "../src/browser/resolver.js";
import { UxAuditResultSchema, UxFindingSchema, UxStepSchema } from "../src/schema.js";
import { runUxAudit } from "../src/ux/runner.js";

const TMP_DIR = path.resolve("tests/.test-output/ux-phase2");

describe("UX Module Phase 2: Steps, Annotate & Fail-Closed Gating (TDD)", () => {
  let browser: Browser;

  beforeAll(async () => {
    fs.mkdirSync(TMP_DIR, { recursive: true });
    browser = await launchBrowser();
  });

  afterAll(async () => {
    if (browser) await browser.close().catch(() => {});
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("executes interactive steps: catches Dead CTA (step-no-effect) and verifies assertFocus", async () => {
    const htmlPath = path.join(TMP_DIR, "interactive.html");
    fs.writeFileSync(
      htmlPath,
      `<!doctype html>
      <html lang="en" dir="ltr">
      <head><style>
        body { margin: 0; padding: 20px; font-family: sans-serif; background: #fff; color: #111; }
        button { min-height: 44px; min-width: 120px; }
        #modal { display: none; }
        #modal.open { display: block; }
      </style></head>
      <body>
        <h1>Interactive Page</h1>
        <button id="open-modal">Open Modal</button>
        <button id="dead-cta">View Deal</button>
        <div id="modal">
          <label for="first-input">Name</label>
          <input id="first-input" type="text" style="font-size:16px" />
        </div>
        <script>
          document.getElementById('open-modal').addEventListener('click', () => {
            document.getElementById('modal').classList.add('open');
            document.getElementById('first-input').focus();
          });
          // #dead-cta intentionally does nothing!
        </script>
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
        steps: [
          { action: "click", selector: "#open-modal" },
          { action: "assertFocus", expectedSelector: "#first-input" },
          { action: "assertEffect", selector: "#dead-cta", expect: "url-change", timeoutMs: 200 },
        ],
      },
      browser
    );

    const stepRules = result.findings.filter((f) => f.rule.startsWith("step-"));
    expect(stepRules.some((f) => f.rule === "step-no-effect" && f.selector === "#dead-cta")).toBe(true);
    expect(stepRules.some((f) => f.rule === "step-focus-mismatch")).toBe(false);
    expect(result.ok).toBe(false);
  });

  it("generates annotated PNG screenshot via sharp SVG overlay when outDir is provided", async () => {
    const htmlPath = path.join(TMP_DIR, "annotate-target.html");
    const outDir = path.join(TMP_DIR, "out");
    fs.writeFileSync(
      htmlPath,
      `<!doctype html>
      <html lang="en" dir="ltr">
      <head><style>body { margin: 0; background: #fff; } .pale { color: #ccc; font-size: 14px; }</style></head>
      <body><h1>Test</h1><p class="pale">Low contrast</p></body>
      </html>`,
      "utf8"
    );

    const result = await runUxAudit(
      {
        targetUrl: htmlPath,
        expectedDir: "ltr",
        viewports: [{ width: 800, height: 600 }],
        outDir,
        annotate: true,
        cdpInspect: false,
      },
      browser
    );

    const shotPath = result.annotatedScreenshots["800x600"];
    expect(shotPath).toBeDefined();
    expect(fs.existsSync(shotPath)).toBe(true);

    const meta = await sharp(shotPath).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(800);
    expect(meta.height).toBe(600);
  });

  it("enforces fail-closed gating by severity and rule ID independently of 0..100 score", async () => {
    const htmlPath = path.join(TMP_DIR, "gating.html");
    fs.writeFileSync(
      htmlPath,
      `<!doctype html>
      <html lang="en" dir="ltr">
      <head><style>body { margin: 0; background: #fff; color: #111; } .tiny { font-size: 10px; }</style></head>
      <body><h1>Heading</h1><p class="tiny">Small text (major severity 2)</p></body>
      </html>`,
      "utf8"
    );

    // Default failOn (blocker, critical) -> passes because small-text at 10px is major (2)
    const passRes = await runUxAudit(
      {
        targetUrl: htmlPath,
        expectedDir: "ltr",
        viewports: [{ width: 1280, height: 800 }],
        cdpInspect: false,
      },
      browser
    );
    expect(passRes.ok).toBe(true);
    expect(passRes.counts.major).toBeGreaterThan(0);

    // Explicit failOn: ["major"] -> must fail even though score is ~96
    const failRes = await runUxAudit(
      {
        targetUrl: htmlPath,
        expectedDir: "ltr",
        viewports: [{ width: 1280, height: 800 }],
        failOn: ["major"],
        cdpInspect: false,
      },
      browser
    );
    expect(failRes.score).toBeGreaterThan(90);
    expect(failRes.ok).toBe(false);
  });

  it("exposes UX Zod schemas from src/schema.ts and enforces CLI exit codes (0/1/2)", () => {
    expect(UxStepSchema.safeParse({ action: "assertFocus", expectedSelector: "#btn" }).success).toBe(true);
    expect(UxFindingSchema).toBeDefined();
    expect(UxAuditResultSchema).toBeDefined();

    const htmlPath = path.join(TMP_DIR, "cli-ux.html");
    fs.writeFileSync(
      htmlPath,
      `<!doctype html>
      <html lang="en" dir="ltr">
      <head><style>body { margin: 0; background: #fff; color: #111; } .tiny { font-size: 10px; }</style></head>
      <body><h1>CLI UX</h1><p class="tiny">Small text</p></body>
      </html>`,
      "utf8"
    );

    const cliPath = path.resolve("dist/cli.js");
    const passRun = spawnSync(
      process.execPath,
      [cliPath, "ux", "-t", htmlPath, "--expected-dir", "ltr", "--viewports", "1280x800", "--fail-on", "critical", "--json"],
      { encoding: "utf8" }
    );
    expect(passRun.status).toBe(0);
    expect(UxAuditResultSchema.safeParse(JSON.parse(passRun.stdout)).success).toBe(true);

    const failRun = spawnSync(
      process.execPath,
      [cliPath, "ux", "-t", htmlPath, "--expected-dir", "ltr", "--viewports", "1280x800", "--fail-on", "major", "--json"],
      { encoding: "utf8" }
    );
    expect(failRun.status).toBe(1);

    const errRun = spawnSync(
      process.execPath,
      [cliPath, "ux", "-t", path.join(TMP_DIR, "missing.html"), "--json"],
      { encoding: "utf8" }
    );
    expect(errRun.status).toBe(2);
  });
});
