import fs from "node:fs";
import path from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { launchBrowser } from "../browser/resolver.js";
import { createCdpStyleInspector, type CdpStyleInspector } from "../browser/cdp-styles.js";
import { findProjectRoot, startStaticServer, type StaticServerInstance } from "../server/static-host.js";
import { runDomLayoutLint, type DomLayoutLintResult } from "../lint/dom-layout-lint.js";
import { trimSuiteEvidence } from "../evidence/trimmer.js";
import { buildUxFinding } from "./helpers.js";
import { auditContrastAndReadability } from "./contrast.js";
import { auditTargetsAndForms } from "./targets-forms.js";
import { auditInteraction } from "./interaction.js";
import { auditDensityAndLayout } from "./density.js";
import { auditRtlBidi } from "./rtl-bidi.js";
import {
  UxAuditOptionsSchema,
  type UxAuditOptions,
  type UxAuditResult,
  type UxFinding,
} from "./schema.js";

function mapDomLintToFindings(lint: DomLayoutLintResult, viewportLabel: string): UxFinding[] {
  const findings: UxFinding[] = [];

  if (!lint.rtl.ok) {
    findings.push(
      buildUxFinding({
        rule: "rtl-direction",
        severity: 3,
        principle: "RTL / Localization",
        viewport: viewportLabel,
        selector: "html",
        evidence: { dir: lint.rtl.dir, expected: lint.rtl.expected },
        fixHint: `Set dir="${lint.rtl.expected}" on the root <html> element.`,
      })
    );
  }

  if (!lint.fonts.ok) {
    findings.push(
      buildUxFinding({
        rule: "font-unavailable",
        severity: 2,
        principle: "Typography / Webfont Integrity",
        viewport: viewportLabel,
        selector: "body",
        evidence: lint.fonts,
        fixHint: `Ensure font family "${lint.fonts.familyChecked || "configured"}" is loaded and available.`,
      })
    );
  }

  if (!lint.horizontalOverflow.ok) {
    findings.push(
      buildUxFinding({
        rule: "horizontal-overflow",
        severity: 3,
        principle: "Responsive Layout (WCAG 2.2 §1.4.10)",
        viewport: viewportLabel,
        selector: "body",
        evidence: {
          scrollWidth: lint.horizontalOverflow.scrollWidth,
          viewportWidth: lint.horizontalOverflow.viewportWidth,
          deltaPx: lint.horizontalOverflow.delta,
          culprits: lint.horizontalOverflow.culprits,
        },
        fixHint: `Eliminate ${lint.horizontalOverflow.delta}px horizontal overflow at viewport ${viewportLabel}.`,
      })
    );
  }

  for (const cg of lint.containerOverflows) {
    for (const v of cg.violations.slice(0, 5)) {
      findings.push(
        buildUxFinding({
          rule: "container-overflow",
          severity: 2,
          principle: "Layout Containment",
          viewport: viewportLabel,
          selector: v.child.selector || v.child.id || cg.container,
          bounds: {
            x: Math.round(v.child.rect.left),
            y: Math.round(v.child.rect.top),
            width: Math.round(v.child.rect.width),
            height: Math.round(v.child.rect.height),
          },
          evidence: { container: cg.container, overflow: v.overflow },
          fixHint: `Prevent child ${v.child.selector || v.child.id} from overflowing container ${cg.container}.`,
        })
      );
    }
  }

  for (const sg of lint.siblingOverlaps) {
    for (const ov of sg.overlaps.slice(0, 5)) {
      findings.push(
        buildUxFinding({
          rule: "sibling-overlap",
          severity: 2,
          principle: "Layout Integrity",
          viewport: viewportLabel,
          selector: ov.a.selector || ov.a.id || sg.group,
          bounds: {
            x: Math.round(ov.a.rect.left),
            y: Math.round(ov.a.rect.top),
            width: Math.round(ov.a.rect.width),
            height: Math.round(ov.a.rect.height),
          },
          evidence: {
            group: sg.group,
            otherSelector: ov.b.selector || ov.b.id,
            intersectionArea: Math.round(ov.intersectionArea),
          },
          fixHint: `Resolve overlap (${Math.round(ov.intersectionArea)}px²) between ${ov.a.selector || ov.a.id} and ${ov.b.selector || ov.b.id}.`,
        })
      );
    }
  }

  return findings;
}

const RULE_TO_CSS_PROP: Record<string, string> = {
  "contrast-text": "color",
  "small-text": "font-size",
  "input-zoom": "font-size",
  "text-clipped": "overflow-x",
  "rtl-text-left": "text-align",
  "control-obscured": "z-index",
};

function computeInformationalScore(counts: UxAuditResult["counts"]): number {
  const penalty =
    counts.blocker * 12 +
    counts.critical * 8 +
    counts.major * 4 +
    Math.min(5, counts.minor);
  return Math.max(0, 100 - penalty);
}

function shouldFail(findings: UxFinding[], failOn: string[]): boolean {
  const tokens = failOn.map((t) => t.toLowerCase());
  if (tokens.includes("all")) {
    return findings.some((f) => f.severity > 0);
  }
  return findings.some(
    (f) => tokens.includes(f.severityLabel) || tokens.includes(f.rule.toLowerCase())
  );
}

export async function runUxAudit(
  rawOptions: UxAuditOptions,
  existingBrowser?: Browser
): Promise<UxAuditResult> {
  const startTime = Date.now();
  const options = UxAuditOptionsSchema.parse(rawOptions);

  let targetUrl = options.targetUrl;
  let server: StaticServerInstance | undefined;
  let browser = existingBrowser;
  const shouldCloseBrowser = !existingBrowser;
  let context: BrowserContext | undefined;

  try {
    const isRemote =
      targetUrl.startsWith("http://") ||
      targetUrl.startsWith("https://") ||
      targetUrl.startsWith("data:");
    if (!isRemote) {
      const resolved = path.resolve(targetUrl);
      if (!fs.existsSync(resolved)) {
        throw new Error(`Target HTML file not found: ${targetUrl}`);
      }
      const projectRoot = findProjectRoot(targetUrl, options.root);
      server = await startStaticServer(projectRoot);
      targetUrl = server.getUrlForFile(targetUrl);
    }

    if (!browser) {
      browser = await launchBrowser();
    }

    const storageStateObj =
      options.storageState && fs.existsSync(path.resolve(options.storageState))
        ? path.resolve(options.storageState)
        : undefined;

    context = await browser.newContext({
      ...(storageStateObj ? { storageState: storageStateObj } : {}),
      ignoreHTTPSErrors: true,
    });

    const page: Page = await context.newPage();
    const allFindings: UxFinding[] = [];
    const viewportLabels: string[] = [];
    const annotatedScreenshots: Record<string, string> = {};

    if (options.outDir) {
      fs.mkdirSync(path.resolve(options.outDir), { recursive: true });
    }

    for (const vp of options.viewports) {
      const vpLabel = `${vp.width}x${vp.height}`;
      viewportLabels.push(vpLabel);
      const isMobile = vp.width <= 480;

      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(targetUrl, { waitUntil: "networkidle", timeout: 30000 });

      // Optional interactive steps (Phase 2 hook)
      if (options.steps.length > 0) {
        const { executeUxSteps } = await import("./steps.js");
        const stepFindings = await executeUxSteps(page, options.steps, vpLabel);
        allFindings.push(...stepFindings);
      }

      // 1. Compose existing runDomLayoutLint (no duplication)
      const lintRes = await runDomLayoutLint(page, {
        expectedDir: options.expectedDir,
        expectedFontFamily: options.expectedFontFamily,
        containers: options.containers,
        siblingGroups: options.siblingGroups,
        ...(options.ignoreOverlapSelectors ? { ignoreOverlapSelectors: options.ignoreOverlapSelectors } : {}),
        ...(options.tolerancePx !== undefined ? { tolerancePx: options.tolerancePx } : {}),
      });
      allFindings.push(...mapDomLintToFindings(lintRes, vpLabel));

      // 2. Run deterministic UX probes
      const [contrastFindings, targetFormFindings, interactionFindings, densityFindings, rtlFindings] =
        await Promise.all([
          auditContrastAndReadability(page, vpLabel, isMobile),
          auditTargetsAndForms(page, vpLabel, isMobile),
          auditInteraction(page, vpLabel),
          auditDensityAndLayout(page, vpLabel),
          auditRtlBidi(page, vpLabel, options.expectedDir),
        ]);

      const vpFindings = [
        ...mapDomLintToFindings(lintRes, vpLabel).slice(0, 0), // already pushed
        ...contrastFindings,
        ...targetFormFindings,
        ...interactionFindings,
        ...densityFindings,
        ...rtlFindings,
      ];

      // 3. Lazy CDP style source lookup for top violating selectors
      if (options.cdpInspect && vpFindings.length > 0) {
        let inspector: CdpStyleInspector | undefined;
        try {
          inspector = await createCdpStyleInspector(page);
          for (const f of vpFindings.slice(0, 15)) {
            const prop = RULE_TO_CSS_PROP[f.rule];
            if (!prop || f.selector === "body" || f.selector === "html") continue;
            const ruleSource = await inspector.inspect(f.selector, prop);
            if (ruleSource) f.cssRuleSource = ruleSource;
          }
        } catch {
          // Non-fatal if CDP is unavailable
        } finally {
          if (inspector) await inspector.dispose();
        }
      }

      allFindings.push(...vpFindings);

      // 4. Optional annotated screenshot via sharp SVG overlay (Phase 2)
      if (options.outDir && options.annotate) {
        const { annotateViewportScreenshot } = await import("./annotate.js");
        const outPath = path.join(path.resolve(options.outDir), `ux-${vpLabel}-annotated.png`);
        const vpAll = allFindings.filter((f) => f.viewport === vpLabel);
        await annotateViewportScreenshot(page, vpAll, outPath);
        annotatedScreenshots[vpLabel] = outPath;
      }
    }

    // Sort findings by severity descending, then rule, and assign sequential IDs F-01..F-NN
    allFindings.sort((a, b) => b.severity - a.severity || a.rule.localeCompare(b.rule));
    allFindings.forEach((f, idx) => {
      f.id = `F-${String(idx + 1).padStart(2, "0")}`;
    });

    const counts = {
      blocker: allFindings.filter((f) => f.severity === 4).length,
      critical: allFindings.filter((f) => f.severity === 3).length,
      major: allFindings.filter((f) => f.severity === 2).length,
      minor: allFindings.filter((f) => f.severity === 1).length,
      info: allFindings.filter((f) => f.severity === 0).length,
      total: allFindings.length,
    };

    const score = computeInformationalScore(counts);
    const ok = !shouldFail(allFindings, options.failOn);

    // Map findings into trimmer-compatible suite evidence
    const trimmed = trimSuiteEvidence(
      allFindings.map((f) => ({
        checkType: "ux",
        name: f.rule,
        selector: f.selector,
        rule: f.rule,
        ok: f.severity === 0,
        summary: `[${f.severityLabel.toUpperCase()}] ${f.rule} on ${f.selector} (${f.viewport}): ${f.fixHint}`,
        culprits: [{ selector: f.selector, ...f.evidence }],
      }))
    );

    const summary = ok
      ? `UX audit passed (${viewportLabels.join(", ")}): ${counts.total} findings (0 blocking), informational score ${score}/100.`
      : `UX audit failed (${viewportLabels.join(", ")}): ${counts.blocker} blocker, ${counts.critical} critical, ${counts.major} major, ${counts.minor} minor (score ${score}/100).`;

    return {
      ok,
      targetUrl: options.targetUrl,
      timestamp: new Date().toISOString(),
      durationMs: Date.now() - startTime,
      score,
      counts,
      viewports: viewportLabels,
      findings: allFindings,
      trimmed: trimmed as unknown as Record<string, unknown>,
      annotatedScreenshots,
      summary,
    };
  } finally {
    if (context) await context.close().catch(() => {});
    if (shouldCloseBrowser && browser) await browser.close().catch(() => {});
    if (server) await server.close().catch(() => {});
  }
}
