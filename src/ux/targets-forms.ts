import type { Page } from "playwright-core";
import { buildUxFinding, type RawFindingInput } from "./helpers.js";
import type { UxFinding } from "./schema.js";

export async function auditTargetsAndForms(
  page: Page,
  viewportLabel: string,
  isMobile: boolean
): Promise<UxFinding[]> {
  const raw = await page.evaluate(({ mobile }) => {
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

    const targetSmall: any[] = [];
    const targetTouch: any[] = [];
    const nameMissing: any[] = [];
    const labelPlaceholder: any[] = [];
    const headingOrder: any[] = [];

    const interSelector =
      'a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=tab],[role=checkbox],[role=switch],[onclick]';
    for (const el of Array.from(document.querySelectorAll(interSelector))) {
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      const w = Math.round(r.width);
      const h = Math.round(r.height);
      const sel = buildSelector(el);
      const bounds = rectOf(el);

      if (w < 24 || h < 24) {
        targetSmall.push({ selector: sel, bounds, width: w, height: h });
      } else if (mobile && (w < 44 || h < 44)) {
        targetTouch.push({ selector: sel, bounds, width: w, height: h });
      }

      if (el.tagName === "BUTTON" || el.tagName === "A" || el.getAttribute("role") === "button") {
        const text = (el.textContent || "").trim();
        const ariaLabel = (el.getAttribute("aria-label") || "").trim();
        const ariaLabelledBy = (el.getAttribute("aria-labelledby") || "").trim();
        const title = (el.getAttribute("title") || "").trim();
        const imgAlt = el.querySelector("img[alt]")?.getAttribute("alt")?.trim() || "";
        if (!text && !ariaLabel && !ariaLabelledBy && !title && !imgAlt) {
          nameMissing.push({ selector: sel, bounds });
        }
      }
    }

    for (const input of Array.from(document.querySelectorAll("input:not([type=hidden]),select,textarea"))) {
      if (!isVisible(input)) continue;
      const type = (input.getAttribute("type") || "text").toLowerCase();
      if (["submit", "button", "reset", "checkbox", "radio"].includes(type)) continue;
      const id = input.getAttribute("id");
      const hasForLabel = id ? Boolean(document.querySelector(`label[for="${CSS.escape(id)}"]`)) : false;
      const hasParentLabel = Boolean(input.closest("label"));
      const hasAria = Boolean(
        (input.getAttribute("aria-label") || "").trim() ||
          (input.getAttribute("aria-labelledby") || "").trim()
      );
      const placeholder = (input.getAttribute("placeholder") || "").trim();
      if (!hasForLabel && !hasParentLabel && !hasAria && placeholder) {
        labelPlaceholder.push({
          selector: buildSelector(input),
          bounds: rectOf(input),
          placeholder,
        });
      }
    }

    const headings = Array.from(document.querySelectorAll("h1,h2,h3,h4,h5,h6")).filter(isVisible);
    let prevLevel = 0;
    let h1Count = 0;
    for (const h of headings) {
      const level = parseInt(h.tagName.slice(1), 10);
      if (level === 1) h1Count++;
      if (prevLevel > 0 && level > prevLevel + 1) {
        headingOrder.push({
          selector: buildSelector(h),
          bounds: rectOf(h),
          expectedMaxLevel: prevLevel + 1,
          actualLevel: level,
        });
      }
      prevLevel = level;
    }
    if (headings.length > 0 && h1Count === 0) {
      headingOrder.push({
        selector: buildSelector(headings[0]),
        bounds: rectOf(headings[0]),
        issue: "missing-h1",
      });
    } else if (h1Count > 1) {
      headingOrder.push({
        selector: buildSelector(headings.find((h) => h.tagName === "H1") || headings[0]),
        bounds: rectOf(headings[0]),
        issue: "multiple-h1",
        h1Count,
      });
    }

    return { targetSmall, targetTouch, nameMissing, labelPlaceholder, headingOrder };
  }, { mobile: isMobile });

  const findings: RawFindingInput[] = [];

  for (const t of raw.targetSmall.slice(0, 15)) {
    findings.push({
      rule: "target-small",
      severity: 3,
      principle: "WCAG 2.2 §2.5.8",
      viewport: viewportLabel,
      selector: t.selector,
      bounds: t.bounds,
      evidence: { width: t.width, height: t.height, minimumPx: 24 },
      fixHint: `Increase interactive target size from ${t.width}x${t.height}px to at least 24x24px (44x44px recommended on touch).`,
    });
  }

  for (const t of raw.targetTouch.slice(0, 15)) {
    findings.push({
      rule: "target-touch",
      severity: 2,
      principle: "WCAG 2.2 §2.5.5 / Fitts's Law",
      viewport: viewportLabel,
      selector: t.selector,
      bounds: t.bounds,
      evidence: { width: t.width, height: t.height, minimumMobilePx: 44 },
      fixHint: `Increase mobile touch target from ${t.width}x${t.height}px to at least 44x44px.`,
    });
  }

  for (const n of raw.nameMissing.slice(0, 15)) {
    findings.push({
      rule: "name-missing",
      severity: 3,
      principle: "WCAG 2.2 §4.1.2",
      viewport: viewportLabel,
      selector: n.selector,
      bounds: n.bounds,
      evidence: { missingAccessibleName: true },
      fixHint: `Add descriptive text or an aria-label attribute to ${n.selector}.`,
    });
  }

  for (const l of raw.labelPlaceholder.slice(0, 15)) {
    findings.push({
      rule: "label-placeholder",
      severity: 3,
      principle: "WCAG 2.2 §3.3.2 / Nielsen #6",
      viewport: viewportLabel,
      selector: l.selector,
      bounds: l.bounds,
      evidence: { placeholder: l.placeholder },
      fixHint: `Add a visible <label> (or aria-label) to ${l.selector} instead of relying solely on placeholder="${l.placeholder}".`,
    });
  }

  for (const h of raw.headingOrder.slice(0, 10)) {
    findings.push({
      rule: "heading-order",
      severity: 2,
      principle: "WCAG 2.2 §1.3.1",
      viewport: viewportLabel,
      selector: h.selector,
      bounds: h.bounds,
      evidence: h,
      fixHint: h.issue
        ? `Ensure the page has exactly one visible <h1> heading.`
        : `Do not skip heading levels (found <h${h.actualLevel}> after <h${h.expectedMaxLevel - 1}>).`,
    });
  }

  return findings.map((f) => buildUxFinding(f));
}
