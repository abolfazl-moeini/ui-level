import type { Page } from "playwright-core";
import { buildUxFinding } from "./helpers.js";
import type { UxFinding, UxStep } from "./schema.js";

/**
 * Executes lightweight deterministic interactive steps and reports focus/effect failures.
 */
export async function executeUxSteps(
  page: Page,
  steps: UxStep[],
  viewportLabel: string
): Promise<UxFinding[]> {
  const findings: UxFinding[] = [];

  for (const step of steps) {
    if (step.action === "wait") {
      await page.waitForTimeout(step.ms);
      continue;
    }

    if (step.action === "click") {
      await page.locator(step.selector).first().click({ timeout: step.timeoutMs ?? 5000 });
      continue;
    }

    if (step.action === "fill") {
      await page.locator(step.selector).first().fill(step.value);
      continue;
    }

    if (step.action === "assertFocus") {
      const focusRes = await page.evaluate((expectedSel) => {
        const ae = document.activeElement;
        const expected = document.querySelector(expectedSel);
        return {
          matched: Boolean(ae && expected && (ae === expected || expected.contains(ae))),
          actualTag: ae?.tagName?.toLowerCase() || null,
          actualId: ae?.id ? `#${ae.id}` : null,
        };
      }, step.expectedSelector);

      if (!focusRes.matched) {
        findings.push(
          buildUxFinding({
            rule: "step-focus-mismatch",
            severity: 3,
            principle: "Interaction / Keyboard Focus",
            viewport: viewportLabel,
            selector: step.expectedSelector,
            evidence: {
              expectedSelector: step.expectedSelector,
              actualActiveElement: focusRes.actualId || focusRes.actualTag || "none",
            },
            fixHint: `Ensure ${step.expectedSelector} receives focus (autoFocus) when triggered.`,
          })
        );
      }
      continue;
    }

    if (step.action === "assertEffect") {
      const beforeUrl = page.url();
      const beforeHtmlLen = await page.evaluate(() => document.body.innerHTML.length);
      const timeout = step.timeoutMs ?? 500;

      const loc = page.locator(step.selector).first();
      const box = await loc.boundingBox().catch(() => null);
      await loc.click({ timeout: 5000 });
      await page.waitForTimeout(timeout);

      let passed = false;
      const afterUrl = page.url();
      const afterHtmlLen = await page.evaluate(() => document.body.innerHTML.length);

      if (step.expect === "url-change") {
        passed = afterUrl !== beforeUrl;
      } else if (step.expect === "dom-change") {
        passed = afterHtmlLen !== beforeHtmlLen;
      } else if (step.expect === "toast") {
        const toastSel = step.toastSelector || '[role="status"], [role="alert"]';
        passed = await page.locator(toastSel).first().isVisible().catch(() => false);
      }

      if (!passed) {
        findings.push(
          buildUxFinding({
            rule: "step-no-effect",
            severity: 4,
            principle: "Nielsen #1 / Peak-End Rule (Dead CTA)",
            viewport: viewportLabel,
            selector: step.selector,
            ...(box
              ? {
                  bounds: {
                    x: Math.round(box.x),
                    y: Math.round(box.y),
                    width: Math.round(box.width),
                    height: Math.round(box.height),
                  },
                }
              : {}),
            evidence: {
              expectedEffect: step.expect,
              beforeUrl,
              afterUrl,
              beforeHtmlLen,
              afterHtmlLen,
            },
            fixHint: `Clicking ${step.selector} produced no observable "${step.expect}" effect. Wire the handler or navigation target.`,
          })
        );
      }
    }
  }

  return findings;
}
