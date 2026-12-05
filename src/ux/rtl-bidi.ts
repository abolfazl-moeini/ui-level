import type { Page } from "playwright-core";
import { buildUxFinding, type RawFindingInput } from "./helpers.js";
import type { UxFinding } from "./schema.js";

export async function auditRtlBidi(
  page: Page,
  viewportLabel: string,
  expectedDir: "rtl" | "ltr"
): Promise<UxFinding[]> {
  if (expectedDir !== "rtl") return [];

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

    const PERSIAN_ARABIC_RE = /[\u0600-\u06FF]/;
    const bidiMismatches: any[] = [];
    const textLefts: any[] = [];

    for (const el of Array.from(document.querySelectorAll("body *")).slice(0, 3000)) {
      if (!isVisible(el)) continue;
      const directText = Array.from(el.childNodes)
        .filter((n) => n.nodeType === 3)
        .map((n) => n.textContent || "")
        .join("")
        .trim();
      if (!directText || !PERSIAN_ARABIC_RE.test(directText)) continue;

      const s = getComputedStyle(el);
      const attrDir = el.getAttribute("dir");
      if (attrDir === "ltr" || (s.direction === "ltr" && el.closest('[dir="ltr"]'))) {
        bidiMismatches.push({
          selector: buildSelector(el),
          bounds: rectOf(el),
          direction: attrDir || s.direction,
          textSample: directText.slice(0, 40),
        });
      } else if (s.textAlign === "left") {
        textLefts.push({
          selector: buildSelector(el),
          bounds: rectOf(el),
          textSample: directText.slice(0, 40),
        });
      }
    }

    return { bidiMismatches, textLefts };
  });

  const findings: RawFindingInput[] = [];

  for (const m of raw.bidiMismatches.slice(0, 15)) {
    findings.push({
      rule: "rtl-bidi-mismatch",
      severity: 2,
      principle: "RTL / Persian Bidi",
      viewport: viewportLabel,
      selector: m.selector,
      bounds: m.bounds,
      evidence: { direction: m.direction, textSample: m.textSample },
      fixHint: `Set dir="rtl" on ${m.selector} containing Persian/Arabic text, and isolate only numeric spans with dir="ltr" if needed.`,
    });
  }

  for (const tl of raw.textLefts.slice(0, 15)) {
    findings.push({
      rule: "rtl-text-left",
      severity: 1,
      principle: "RTL / Persian Alignment",
      viewport: viewportLabel,
      selector: tl.selector,
      bounds: tl.bounds,
      evidence: { textAlign: "left", textSample: tl.textSample },
      fixHint: `Use text-align: right (or text-start) instead of text-align: left for Persian text in ${tl.selector}.`,
    });
  }

  return findings.map((f) => buildUxFinding(f));
}
