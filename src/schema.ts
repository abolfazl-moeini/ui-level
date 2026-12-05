import { z } from "zod";

export const ViewportSchema = z.object({
  width: z.number().int().positive().default(1280),
  height: z.number().int().positive().default(800),
  deviceScaleFactor: z.number().positive().default(2),
});

export type ViewportConfig = z.infer<typeof ViewportSchema>;

export const GeometryRectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

export type GeometryRect = z.infer<typeof GeometryRectSchema>;

export const StyleSpecSchema = z.object({
  paddingTop: z.number().optional(),
  paddingRight: z.number().optional(),
  paddingBottom: z.number().optional(),
  paddingLeft: z.number().optional(),

  marginTop: z.number().optional(),
  marginRight: z.number().optional(),
  marginBottom: z.number().optional(),
  marginLeft: z.number().optional(),

  borderTopWidth: z.number().optional(),
  borderRightWidth: z.number().optional(),
  borderBottomWidth: z.number().optional(),
  borderLeftWidth: z.number().optional(),

  borderTopLeftRadius: z.number().optional(),
  borderTopRightRadius: z.number().optional(),
  borderBottomRightRadius: z.number().optional(),
  borderBottomLeftRadius: z.number().optional(),

  rowGap: z.number().optional(),
  columnGap: z.number().optional(),

  fontSize: z.number().optional(),
  lineHeight: z.number().optional(),
  fontWeight: z.number().optional(),
  letterSpacing: z.number().optional(),
  fontFamily: z.string().optional(),

  color: z.string().optional(),
  backgroundColor: z.string().optional(),

  display: z.string().optional(),
  flexDirection: z.string().optional(),
  justifyContent: z.string().optional(),
  alignItems: z.string().optional(),

  width: z.number().optional(),
  height: z.number().optional(),
});

export type StyleSpec = z.infer<typeof StyleSpecSchema>;

export const NodeSpecSchema = z.object({
  id: z.string(),
  figmaId: z.string().optional(),
  mappedRefId: z.string().optional(),
  mappedRefIds: z.array(z.string()).optional(),
  selector: z.string(),
  tagName: z.string().optional(),
  role: z.string().optional(),
  classes: z.array(z.string()).optional(),
  direction: z.enum(["ltr", "rtl"]).optional(),
  rect: GeometryRectSchema,
  styles: StyleSpecSchema,
  text: z.string().optional(),
  renderedLines: z.number().int().nonnegative().optional(),
  textRects: z.array(GeometryRectSchema).optional(),
});

export type NodeSpec = z.infer<typeof NodeSpecSchema>;

export const NormalizedSpecSchema = z.object({
  adapter: z.enum(["html", "figma", "image"]),
  viewport: ViewportSchema,
  nodes: z.array(NodeSpecSchema).min(1, "NormalizedSpec must contain at least one node"),
  imagePath: z.string().optional(),
});

export type NormalizedSpec = z.infer<typeof NormalizedSpecSchema>;

export const CssRuleSourceSchema = z.object({
  file: z.string().optional(),
  line: z.number().int().optional(),
  column: z.number().int().optional(),
  selector: z.string().optional(),
  cssText: z.string().optional(),
});

export type CssRuleSource = z.infer<typeof CssRuleSourceSchema>;

export const StyleViolationSchema = z.object({
  selector: z.string(),
  property: z.string(),
  expected: z.union([z.string(), z.number()]),
  actual: z.union([z.string(), z.number()]),
  delta: z.union([z.string(), z.number()]),
  unit: z.enum(["px", "dE00", "str", "scale"]),
  cssRuleSource: CssRuleSourceSchema.optional(),
  fixHint: z.string(),
});

export type StyleViolation = z.infer<typeof StyleViolationSchema>;

export const GeometryViolationSchema = z.object({
  selector: z.string(),
  expected: GeometryRectSchema,
  actual: GeometryRectSchema,
  delta: z.object({
    dx: z.number(),
    dy: z.number(),
    dWidth: z.number(),
    dHeight: z.number(),
  }),
  fixHint: z.string(),
});

export type GeometryViolation = z.infer<typeof GeometryViolationSchema>;

export const DiffRegionSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  pixelCount: z.number().int().nonnegative(),
  overlappingSelectors: z.array(z.string()),
  refColor: z.string().optional(),
  liveColor: z.string().optional(),
  deltaE: z.number().optional(),
});

export type DiffRegion = z.infer<typeof DiffRegionSchema>;

export const PixelDiffSummarySchema = z.object({
  match: z.boolean(),
  diffCount: z.number().int().nonnegative(),
  diffPercentage: z.number().nonnegative(),
  dimensionDrift: z.boolean(),
  refDimensions: z.object({ width: z.number(), height: z.number() }),
  liveDimensions: z.object({ width: z.number(), height: z.number() }),
  tripletImagePath: z.string().optional(),
  diffImagePath: z.string().optional(),
  regions: z.array(DiffRegionSchema).optional(),
  layoutSimilarity: z.number().min(0).max(1).optional(),
  perceptualSimilarity: z.number().min(0).max(1).optional(),
  noiseMaskFile: z.string().optional(),
  noiseTiles: z.number().int().nonnegative().optional(),
  commonAreaApplied: z.boolean().optional(),
});

export type PixelDiffSummary = z.infer<typeof PixelDiffSummarySchema>;

export const ReferenceManifestSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  slug: z.string().min(1),
  source: z.enum(["figwright", "figma-rest", "normalized", "html", "image"]),
  exportedAt: z.string(),
  figma: z
    .object({
      fileKey: z.string().optional(),
      fileName: z.string().optional(),
      nodeId: z.string().optional(),
      nodeName: z.string().optional(),
      revision: z.string().optional(),
      colorProfile: z.enum(["SRGB", "DISPLAY_P3", "LEGACY"]).optional(),
    })
    .optional(),
  figwright: z
    .object({
      serverVersion: z.string().optional(),
      pluginVersion: z.string().optional(),
      detail: z.enum(["minimal", "compact", "full"]).optional(),
      dedupeComponents: z.boolean().optional(),
    })
    .optional(),
  image: z.object({
    file: z.string().default("reference.png"),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    deviceScaleFactor: z.number().positive(),
  }),
  specFile: z.string().default("reference.json"),
  hashes: z.object({
    specSha256: z.string().length(64),
    imageSha256: z.string().length(64),
  }),
  selectorMap: z.record(z.string(), z.string()).optional(),
  warnings: z.array(z.string()).default([]),
});

export type ReferenceManifest = z.infer<typeof ReferenceManifestSchema>;

export const DeltaPacketSchema = z.object({
  status: z.enum(["pass", "fail"]),
  adapter: z.enum(["html", "figma", "image"]),
  timestamp: z.string(),
  durationMs: z.number(),
  targetUrl: z.string(),
  refSource: z.string(),
  styleViolations: z.array(StyleViolationSchema),
  geometryViolations: z.array(GeometryViolationSchema),
  pixelDiff: PixelDiffSummarySchema,
  summary: z.string(),
  structureLikeness: z
    .object({
      similarity: z.number(),
      missing: z.array(z.object({ name: z.string(), count: z.number() })),
      note: z.string(),
    })
    .optional(),
  horizontalOverflow: z
    .object({
      overflow: z.boolean(),
      scrollWidth: z.number(),
      viewportWidth: z.number(),
      delta: z.number(),
      hint: z.string().optional(),
    })
    .optional(),
  warnings: z.array(z.string()).optional(),
});

export type DeltaPacket = z.infer<typeof DeltaPacketSchema>;

export const ConfigSchema = z.object({
  targetUrl: z.string().default("index.html"),
  ref: z.string().optional(),
  adapter: z.enum(["html", "figma", "image"]).default("html"),
  viewport: ViewportSchema.default({
    width: 1280,
    height: 800,
    deviceScaleFactor: 2,
  }),
  threshold: z.number().min(0).max(1).default(0.05),
  colorThresholdDeltaE: z.number().positive().default(2.0),
  geometryTolerancePx: z.number().nonnegative().default(0.5),
  subpixelTolerancePx: z.number().nonnegative().default(1.0),
  selector: z.string().default("body"),
  refSelector: z.string().optional(),
  selectorMap: z.record(z.string(), z.string()).optional(),
  maskSelectors: z.array(z.string()).default([]),
  injectCss: z.string().optional(),
  ignoreHttpsErrors: z.boolean().default(true),
  skipIntegrityCheck: z.boolean().default(false),
  root: z.string().optional(),
  outputDir: z.string().default(".ui-level"),
  refSpec: z.string().optional(),
  refImage: z.string().optional(),
  autoNoiseMask: z.boolean().default(false),
  commonArea: z.boolean().default(false),
  noiseThreshold: z.number().int().min(0).max(255).default(24),
  figma: z
    .object({
      token: z.string().optional(),
      fileKey: z.string().optional(),
      nodeId: z.string().optional(),
    })
    .optional(),
});

export type UILevelConfig = z.infer<typeof ConfigSchema>;
export type UserUILevelConfig = z.input<typeof ConfigSchema>;

export const UxSeveritySchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(4),
]);
export type UxSeverity = z.infer<typeof UxSeveritySchema>;

export const UxSeverityLabelSchema = z.enum([
  "info",
  "minor",
  "major",
  "critical",
  "blocker",
]);
export type UxSeverityLabel = z.infer<typeof UxSeverityLabelSchema>;

export const SEVERITY_TO_LABEL: Record<UxSeverity, UxSeverityLabel> = {
  0: "info",
  1: "minor",
  2: "major",
  3: "critical",
  4: "blocker",
};

export const LABEL_TO_SEVERITY: Record<UxSeverityLabel, UxSeverity> = {
  info: 0,
  minor: 1,
  major: 2,
  critical: 3,
  blocker: 4,
};

export const UxStepSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("click"),
    selector: z.string().min(1),
    timeoutMs: z.number().int().positive().optional(),
  }),
  z.object({
    action: z.literal("fill"),
    selector: z.string().min(1),
    value: z.string(),
  }),
  z.object({
    action: z.literal("wait"),
    ms: z.number().int().nonnegative(),
  }),
  z.object({
    action: z.literal("assertFocus"),
    expectedSelector: z.string().min(1),
  }),
  z.object({
    action: z.literal("assertEffect"),
    selector: z.string().min(1),
    expect: z.enum(["url-change", "dom-change", "toast"]),
    toastSelector: z.string().optional(),
    timeoutMs: z.number().int().positive().optional(),
  }),
]);
export type UxStep = z.infer<typeof UxStepSchema>;

export const UxFindingSchema = z.object({
  id: z.string(),
  fingerprint: z.string().length(16),
  rule: z.string().min(1),
  severity: UxSeveritySchema,
  severityLabel: UxSeverityLabelSchema,
  principle: z.string().min(1),
  viewport: z.string().min(1),
  selector: z.string().min(1),
  bounds: GeometryRectSchema.optional(),
  evidence: z.record(z.string(), z.unknown()),
  cssRuleSource: CssRuleSourceSchema.optional(),
  fixHint: z.string().min(1),
});
export type UxFinding = z.infer<typeof UxFindingSchema>;

export const UxViewportSchema = z.object({
  width: z.number().int().positive(),
  height: z.number().int().positive(),
});
export type UxViewport = z.infer<typeof UxViewportSchema>;

export const UxAuditOptionsSchema = z.object({
  targetUrl: z.string().min(1),
  root: z.string().optional(),
  storageState: z.string().optional(),
  viewports: z.array(UxViewportSchema).min(1).default([{ width: 1280, height: 800 }]),
  expectedDir: z.enum(["rtl", "ltr"]).default("rtl"),
  expectedFontFamily: z.string().optional(),
  containers: z.array(z.string()).default([]),
  siblingGroups: z.array(z.string()).default([]),
  ignoreOverlapSelectors: z.array(z.string()).optional(),
  tolerancePx: z.number().nonnegative().optional(),
  steps: z.array(UxStepSchema).default([]),
  failOn: z.array(z.string()).default(["blocker", "critical"]),
  outDir: z.string().optional(),
  annotate: z.boolean().default(true),
  cdpInspect: z.boolean().default(true),
  daemon: z.boolean().default(false),
});
export type UxAuditOptions = z.input<typeof UxAuditOptionsSchema>;
export type ParsedUxAuditOptions = z.infer<typeof UxAuditOptionsSchema>;

export const UxAuditCountsSchema = z.object({
  blocker: z.number().int().nonnegative(),
  critical: z.number().int().nonnegative(),
  major: z.number().int().nonnegative(),
  minor: z.number().int().nonnegative(),
  info: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});

export const UxAuditResultSchema = z.object({
  ok: z.boolean(),
  targetUrl: z.string(),
  timestamp: z.string(),
  durationMs: z.number().nonnegative(),
  score: z.number().min(0).max(100),
  counts: UxAuditCountsSchema,
  viewports: z.array(z.string()),
  findings: z.array(UxFindingSchema),
  trimmed: z.record(z.string(), z.unknown()),
  annotatedScreenshots: z.record(z.string(), z.string()),
  summary: z.string(),
});
export type UxAuditResult = z.infer<typeof UxAuditResultSchema>;
