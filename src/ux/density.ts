import type { Page } from "playwright-core";
import { buildUxFinding, type RawFindingInput } from "./helpers.js";
import type { UxFinding } from "./schema.js";

export async function auditDensityAndLayout(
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

    const textClipped: any[] = [];
    const scrollNested: any[] = [];
    const edgeNearMiss: any[] = [];
    const sizes = new Set<number>();
    const radii = new Set<string>();
    const shadows = new Set<string>();

    const all = Array.from(document.querySelectorAll("body *")).slice(0, 3000);
    for (const el of all) {
      if (!isVisible(el)) continue;
      const s = getComputedStyle(el);

      // 1. text-clipped: overflow hidden without ellipsis where scrollWidth > clientWidth + 2
      const hasDirectText = Array.from(el.childNodes).some(
        (n) => n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0
      );
      if (
        hasDirectText &&
        (s.overflowX === "hidden" || s.overflowX === "clip") &&
        s.textOverflow !== "ellipsis" &&
        (el as HTMLElement).clientWidth > 0 &&
        (el as HTMLElement).scrollWidth > (el as HTMLElement).clientWidth + 2
      ) {
        textClipped.push({
          selector: buildSelector(el),
          bounds: rectOf(el),
          scrollWidth: (el as HTMLElement).scrollWidth,
          clientWidth: (el as HTMLElement).clientWidth,
        });
      }

      // 2. scroll-nested: vertical scroller inside another vertical scroller
      if (
        (s.overflowY === "auto" || s.overflowY === "scroll") &&
        (el as HTMLElement).scrollHeight > (el as HTMLElement).clientHeight + 4
      ) {
        let p = el.parentElement;
        while (p && p !== document.body) {
          const ps = getComputedStyle(p);
          if (
            (ps.overflowY === "auto" || ps.overflowY === "scroll") &&
            p.scrollHeight > p.clientHeight + 4
          ) {
            scrollNested.push({
              selector: buildSelector(el),
              bounds: rectOf(el),
              parentSelector: buildSelector(p),
            });
            break;
          }
          p = p.parentElement;
        }
      }

      // 3. Token census
      if (hasDirectText) sizes.add(Math.round(parseFloat(s.fontSize)));
      if (s.borderRadius && s.borderRadius !== "0px") radii.add(s.borderRadius);
      if (s.boxShadow && s.boxShadow !== "none") shadows.add(s.boxShadow);

      // 4. edge-near-miss: children 1-6px off shared left alignment line
      if (el.children.length >= 3 && edgeNearMiss.length < 10) {
        const kids = Array.from(el.children).filter(isVisible);
        if (kids.length >= 3) {
          const lefts = kids.map((k) => ({ k, v: Math.round(k.getBoundingClientRect().left) }));
          const tally: Record<number, number> = {};
          for (const item of lefts) tally[item.v] = (tally[item.v] || 0) + 1;
          const [domStr, domCount] = Object.entries(tally).sort((a, b) => b[1] - a[1])[0];
          const dom = Number(domStr);
          if (domCount >= Math.ceil(kids.length * 0.6)) {
            for (const { k, v } of lefts) {
              const d = Math.abs(v - dom);
              if (d >= 1 && d <= 6) {
                edgeNearMiss.push({
                  selector: buildSelector(k),
                  bounds: rectOf(k),
                  offByPx: d,
                  expectedLeft: dom,
                });
              }
            }
          }
        }
      }
    }

    return {
      textClipped,
      scrollNested,
      edgeNearMiss,
      tokenCounts: {
        fontSizes: sizes.size,
        radii: radii.size,
        shadows: shadows.size,
      },
    };
  });

  const findings: RawFindingInput[] = [];

  for (const tc of raw.textClipped.slice(0, 15)) {
    findings.push({
      rule: "text-clipped",
      severity: 2,
      principle: "Layout / Content Integrity",
      viewport: viewportLabel,
      selector: tc.selector,
      bounds: tc.bounds,
      evidence: { scrollWidth: tc.scrollWidth, clientWidth: tc.clientWidth },
      fixHint: `Text overflows container (${tc.scrollWidth}px > ${tc.clientWidth}px) without ellipsis. Allow wrapping or add text-overflow: ellipsis with tooltip.`,
    });
  }

  for (const sn of raw.scrollNested.slice(0, 10)) {
    findings.push({
      rule: "scroll-nested",
      severity: 2,
      principle: "Usability / Scroll Hygiene",
      viewport: viewportLabel,
      selector: sn.selector,
      bounds: sn.bounds,
      evidence: { parentSelector: sn.parentSelector },
      fixHint: `Avoid nesting a vertical scroll container (${sn.selector}) inside ${sn.parentSelector}.`,
    });
  }

  for (const nm of raw.edgeNearMiss.slice(0, 10)) {
    findings.push({
      rule: "edge-near-miss",
      severity: 1,
      principle: "Gestalt Alignment",
      viewport: viewportLabel,
      selector: nm.selector,
      bounds: nm.bounds,
      evidence: { offByPx: nm.offByPx, expectedLeft: nm.expectedLeft },
      fixHint: `Align ${nm.selector} to the shared ${nm.expectedLeft}px edge (currently off by ${nm.offByPx}px).`,
    });
  }

  if (
    raw.tokenCounts.fontSizes > 12 ||
    raw.tokenCounts.radii > 6 ||
    raw.tokenCounts.shadows > 6
  ) {
    findings.push({
      rule: "token-drift",
      severity: 1,
      principle: "Nielsen #4 (Consistency)",
      viewport: viewportLabel,
      selector: "body",
      evidence: raw.tokenCounts,
      fixHint: `Consolidate design tokens (fontSizes=${raw.tokenCounts.fontSizes}, radii=${raw.tokenCounts.radii}, shadows=${raw.tokenCounts.shadows}).`,
    });
  }

  return findings.map((f) => buildUxFinding(f));
}
