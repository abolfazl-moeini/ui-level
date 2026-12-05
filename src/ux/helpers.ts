import type { GeometryRect } from "../schema.js";
import { defectFingerprint } from "../evidence/trimmer.js";
import {
  SEVERITY_TO_LABEL,
  type UxFinding,
  type UxSeverity,
} from "./schema.js";

export interface RawFindingInput {
  rule: string;
  severity: UxSeverity;
  principle: string;
  viewport: string;
  selector: string;
  bounds?: GeometryRect;
  evidence: Record<string, unknown>;
  fixHint: string;
}

/**
 * Normalizes a raw probe finding into a deterministic UxFinding with a 16-char fingerprint.
 */
export function buildUxFinding(input: RawFindingInput, id = "F-00"): UxFinding {
  const fingerprint = defectFingerprint({
    checkType: "ux",
    selector: input.selector,
    rule: input.rule,
    expected: input.principle,
    actual: input.viewport,
  });

  return {
    id,
    fingerprint,
    rule: input.rule,
    severity: input.severity,
    severityLabel: SEVERITY_TO_LABEL[input.severity],
    principle: input.principle,
    viewport: input.viewport,
    selector: input.selector,
    ...(input.bounds ? { bounds: input.bounds } : {}),
    evidence: input.evidence,
    fixHint: input.fixHint,
  };
}

/**
 * Shared browser-side DOM helper snippet injected into page.evaluate calls.
 * Kept self-contained so probes can execute deterministically without external globals.
 */
export const DOM_PROBE_PREAMBLE = `
  const isVisible = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || s.visibility === 'collapse') return false;
    if (parseFloat(s.opacity) <= 0.05) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const buildSelector = (el) => {
    if (!el || el === document.body) return 'body';
    if (el.id) return '#' + el.id;
    let s = el.tagName.toLowerCase();
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).join('.')
      : '';
    if (cls) s += '.' + cls;
    const p = el.parentElement;
    if (p && p.id) return '#' + p.id + ' > ' + s;
    return s;
  };
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.x),
      y: Math.round(r.y),
      width: Math.round(r.width),
      height: Math.round(r.height),
    };
  };
`;
