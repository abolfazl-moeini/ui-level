import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import type { Page } from "playwright-core";
import type { UxFinding } from "./schema.js";

const SEVERITY_COLORS: Record<number, string> = {
  4: "#D32F2F", // blocker - red
  3: "#D32F2F", // critical - red
  2: "#F57C00", // major - orange
  1: "#F9A825", // minor - amber
  0: "#2E7D32", // info - green
};

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Captures the current viewport screenshot and composites severity-colored
 * bounding boxes and finding IDs via a pure sharp SVG overlay (zero Python/Pillow).
 */
export async function annotateViewportScreenshot(
  page: Page,
  findings: UxFinding[],
  outPath: string
): Promise<string> {
  const rawBuffer = await page.screenshot({ fullPage: false });
  const meta = await sharp(rawBuffer).metadata();
  const width = meta.width || 1280;
  const height = meta.height || 800;

  const vpSize = page.viewportSize() || { width, height };
  const scaleX = width / vpSize.width;
  const scaleY = height / vpSize.height;

  const rectsSvg: string[] = [];
  for (const f of findings) {
    if (!f.bounds || f.bounds.width <= 0 || f.bounds.height <= 0) continue;
    const color = SEVERITY_COLORS[f.severity] || "#F57C00";
    const x = Math.max(0, Math.round(f.bounds.x * scaleX));
    const y = Math.max(0, Math.round(f.bounds.y * scaleY));
    const w = Math.max(4, Math.round(f.bounds.width * scaleX));
    const h = Math.max(4, Math.round(f.bounds.height * scaleY));

    const label = escapeXml(f.id);
    const pillW = Math.max(36, label.length * 10 + 14);
    const pillH = 20;
    const pillY = y >= pillH + 2 ? y - pillH - 2 : Math.min(height - pillH, y + h + 2);
    const pillX = Math.min(x, Math.max(0, width - pillW));

    rectsSvg.push(
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${color}" stroke-width="3" rx="2"/>` +
        `<rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" fill="${color}" rx="3"/>` +
        `<text x="${pillX + 7}" y="${pillY + 14}" font-family="sans-serif" font-size="12" font-weight="bold" fill="#FFFFFF">${label}</text>`
    );
  }

  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  if (rectsSvg.length === 0) {
    await sharp(rawBuffer).png().toFile(outPath);
    return outPath;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${rectsSvg.join("")}</svg>`;
  await sharp(rawBuffer)
    .composite([{ input: Buffer.from(svg), top: 0, left: 0 }])
    .png()
    .toFile(outPath);

  return outPath;
}
