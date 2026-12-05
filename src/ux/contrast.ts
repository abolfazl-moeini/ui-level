import Color from "colorjs.io";
import type { Page } from "playwright-core";
import { buildUxFinding, type RawFindingInput } from "./helpers.js";
import type { UxFinding } from "./schema.js";

export interface RgbaColor {
  r: number;
  g: number;
  b: number;
  a: number;
}

/**
 * Alpha-composites a semi-transparent foreground color over an opaque background color.
 */
export function alphaComposite(fg: RgbaColor, bg: RgbaColor): RgbaColor {
  const a = Math.max(0, Math.min(1, fg.a));
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

/**
 * Computes exact WCAG 2.1/2.2 relative luminance contrast ratio using colorjs.io.
 */
export function computeContrastRatio(fg: RgbaColor, bg: RgbaColor): number {
  const effectiveFg = fg.a < 1 ? alphaComposite(fg, bg) : fg;
  const c1 = new Color("srgb", [effectiveFg.r / 255, effectiveFg.g / 255, effectiveFg.b / 255]);
  const c2 = new Color("srgb", [bg.r / 255, bg.g / 255, bg.b / 255]);
  return c1.contrast(c2, "WCAG21");
}

function parseRgbString(str: string): RgbaColor | null {
  const m = str.match(/rgba?\(([^)]+)\)/);
  if (!m) return null;
  const parts = m[1]
    .split(/[ ,/]+/)
    .filter(Boolean)
    .map(Number);
  if (parts.length < 3 || parts.slice(0, 3).some(Number.isNaN)) return null;
  return {
    r: parts[0],
    g: parts[1],
    b: parts[2],
    a: parts.length > 3 && !Number.isNaN(parts[3]) ? parts[3] : 1,
  };
}

export async function auditContrastAndReadability(
  page: Page,
  viewportLabel: string,
  isMobile: boolean
): Promise<UxFinding[]> {
  const raw = await page.evaluate(
    ({ mobile }) => {
      const isVisible = (el: Element): boolean => {
        const s = getComputedStyle(el);
        if (s.display === "none" || s.visibility === "hidden" || parseFloat(s.opacity) <= 0.05) {
          return false;
        }
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const buildSelector = (el: Element): string => {
        if (el === document.body) return "body";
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
      const parseColor = (str: string) => {
        const m = str && str.match(/rgba?\(([^)]+)\)/);
        if (!m) return null;
        const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
        return { r: p[0], g: p[1], b: p[2], a: p.length > 3 && !isNaN(p[3]) ? p[3] : 1 };
      };
      const over = (fg: any, bg: any) => ({
        r: fg.r * fg.a + bg.r * (1 - fg.a),
        g: fg.g * fg.a + bg.g * (1 - fg.a),
        b: fg.b * fg.a + bg.b * (1 - fg.a),
        a: 1,
      });
      const effBg = (el: Element) => {
        const stack: any[] = [];
        let node: Element | null = el;
        let foundOpaque = false;
        while (node && node !== document.documentElement) {
          const c = parseColor(getComputedStyle(node).backgroundColor);
          if (c && c.a > 0) {
            stack.push(c);
            if (c.a >= 0.99) {
              foundOpaque = true;
              break;
            }
          }
          node = node.parentElement;
        }
        if (!foundOpaque) stack.push({ r: 255, g: 255, b: 255, a: 1 });
        let acc = stack.pop();
        while (stack.length) acc = over(stack.pop(), acc);
        return acc;
      };

      const textSamples: any[] = [];
      const smallTexts: any[] = [];
      const inputZooms: any[] = [];
      const all = Array.from(document.querySelectorAll("body *")).slice(0, 4000);
      for (const el of all) {
        if (!isVisible(el)) continue;
        const cs = getComputedStyle(el);
        const fontSize = parseFloat(cs.fontSize);
        const hasDirectText = Array.from(el.childNodes).some(
          (n) => n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0
        );
        if (hasDirectText) {
          const sel = buildSelector(el);
          const bounds = rectOf(el);
          textSamples.push({
            selector: sel,
            bounds,
            fgStr: cs.color,
            bg: effBg(el),
            fontSize,
            weight: parseInt(cs.fontWeight, 10) || 400,
            text: (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40),
          });
          if (fontSize < 12) smallTexts.push({ selector: sel, bounds, fontSize });
        }
        if (mobile && (el.tagName === "INPUT" || el.tagName === "SELECT" || el.tagName === "TEXTAREA")) {
          const type = (el.getAttribute("type") || "text").toLowerCase();
          if (!["hidden", "checkbox", "radio", "range", "file"].includes(type) && fontSize < 16) {
            inputZooms.push({ selector: buildSelector(el), bounds: rectOf(el), fontSize });
          }
        }
      }
      return { textSamples, smallTexts, inputZooms };
    },
    { mobile: isMobile }
  );

  const findings: RawFindingInput[] = [];
  const seenContrast = new Set<string>();

  for (const item of raw.textSamples) {
    const fg = parseRgbString(item.fgStr);
    if (!fg) continue;
    const ratio = computeContrastRatio(fg, item.bg);
    const isLarge = item.fontSize >= 24 || (item.fontSize >= 18.66 && item.weight >= 700);
    const required = isLarge ? 3.0 : 4.5;
    if (ratio < required) {
      const key = `${item.selector}|${ratio.toFixed(2)}`;
      if (seenContrast.has(key)) continue;
      seenContrast.add(key);
      findings.push({
        rule: "contrast-text",
        severity: 3,
        principle: "WCAG 2.2 §1.4.3",
        viewport: viewportLabel,
        selector: item.selector,
        bounds: item.bounds,
        evidence: {
          ratio: Number(ratio.toFixed(2)),
          required,
          fontSizePx: item.fontSize,
          fontWeight: item.weight,
          textSample: item.text,
        },
        fixHint: `Increase contrast ratio from ${ratio.toFixed(2)}:1 to at least ${required}:1.`,
      });
    }
  }

  for (const st of raw.smallTexts.slice(0, 15)) {
    findings.push({
      rule: "small-text",
      severity: st.fontSize < 9 ? 3 : 2,
      principle: "Typography Readability",
      viewport: viewportLabel,
      selector: st.selector,
      bounds: st.bounds,
      evidence: { fontSizePx: st.fontSize, minimumPx: 12 },
      fixHint: `Increase font-size from ${st.fontSize}px to at least 12px.`,
    });
  }

  for (const iz of raw.inputZooms.slice(0, 10)) {
    findings.push({
      rule: "input-zoom",
      severity: 2,
      principle: "Mobile Usability (iOS Auto-Zoom)",
      viewport: viewportLabel,
      selector: iz.selector,
      bounds: iz.bounds,
      evidence: { fontSizePx: iz.fontSize, minimumMobileInputPx: 16 },
      fixHint: `Set input font-size to at least 16px on mobile to prevent browser auto-zoom on focus.`,
    });
  }

  return findings.map((f) => buildUxFinding(f));
}
