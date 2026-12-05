import type { Page } from "playwright-core";
import { buildUxFinding, type RawFindingInput } from "./helpers.js";
import type { UxFinding } from "./schema.js";

export async function auditInteraction(
  page: Page,
  viewportLabel: string
): Promise<UxFinding[]> {
  const raw = await page.evaluate(() => {
    const isVisible = (el: Element): boolean => {
      const s = getComputedStyle(el);
      if (s.display === "none" || s.visibility === "hidden" || parseFloat(s.opacity) <= 0.05) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const buildSelector = (el: Element): string => {
      if ((el as HTMLElement).id) return "#" + (el as HTMLElement).id;
      let s = el.tagName.toLowerCase();
      const cls =
        typeof (el as HTMLElement).className === "string"
          ? (el as HTMLElement).className.trim().split(/\s+/).filter(Boolean).slice(0, 2).join(".")
          : "";
      if (cls) s += "." + cls;
      return s;
    };
    const rectOf = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
    };

    // 1. Check control-obscured via elementFromPoint on visible interactive elements and [data-tour] targets
    const obscured: any[] = [];
    const targets = Array.from(
      document.querySelectorAll('a[href],button,input:not([type=hidden]),select,textarea,[role=button],[data-tour]')
    );
    for (const el of targets) {
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) continue;
      const hit = document.elementFromPoint(cx, cy);
      if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) {
        // Ignore if hit is inside the same interactive ancestor
        obscured.push({
          selector: buildSelector(el),
          bounds: rectOf(el),
          obscuredBy: buildSelector(hit),
        });
      }
    }

    // 2. Check stylesheets for `:focus { outline: none/0 }` without `:focus-visible`
    let focusOutlineRemoved = false;
    let focusVisiblePresent = false;
    for (const ss of Array.from(document.styleSheets)) {
      let rules: CSSRuleList;
      try {
        rules = ss.cssRules;
      } catch {
        continue;
      }
      if (!rules) continue;
      const walk = (list: CSSRuleList) => {
        for (const r of Array.from(list)) {
          if ((r as CSSGroupingRule).cssRules) {
            walk((r as CSSGroupingRule).cssRules);
          }
          const styleRule = r as CSSStyleRule;
          const st = styleRule.selectorText;
          if (!st) continue;
          if (/:focus-visible/.test(st)) focusVisiblePresent = true;
          if (/:focus(?!-visible)/.test(st)) {
            const cssText = styleRule.style?.cssText || "";
            if (/outline\s*:\s*(none|0(?:px)?)(?:\s|;|$)/i.test(cssText) || styleRule.style?.outlineStyle === "none" || styleRule.style?.outlineWidth === "0px") {
              focusOutlineRemoved = true;
            }
          }
        }
      };
      try {
        walk(rules);
      } catch {
        // Ignore
      }
    }

    return {
      obscured,
      focusRisk: focusOutlineRemoved && !focusVisiblePresent,
    };
  });

  const findings: RawFindingInput[] = [];

  for (const item of raw.obscured.slice(0, 15)) {
    findings.push({
      rule: "control-obscured",
      severity: 3,
      principle: "Interaction / Norman Signifiers",
      viewport: viewportLabel,
      selector: item.selector,
      bounds: item.bounds,
      evidence: { obscuredBy: item.obscuredBy },
      fixHint: `Element ${item.selector} is covered by ${item.obscuredBy}. Adjust z-index or use a non-blocking spotlight cutout.`,
    });
  }

  if (raw.focusRisk) {
    findings.push({
      rule: "focus-outline-removed",
      severity: 3,
      principle: "WCAG 2.2 §2.4.7",
      viewport: viewportLabel,
      selector: "body",
      evidence: { focusOutlineRemoved: true, focusVisiblePresent: false },
      fixHint: "Restore a visible :focus-visible outline instead of suppressing :focus outlines globally.",
    });
  }

  return findings.map((f) => buildUxFinding(f));
}
