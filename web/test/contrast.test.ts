import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * WCAG 2.1 contrast audit of the design tokens in src/styles/global.css, for both themes.
 * Text needs 4.5:1 (AA, normal size); interactive non-text parts such as rating stars need 3:1.
 * If you change a colour token and this fails, adjust the token rather than the threshold.
 */

const css = readFileSync(path.resolve(__dirname, "../src/styles/global.css"), "utf8");

function tokens(blockRe: RegExp): Record<string, string> {
  const body = css.match(blockRe)?.[1];
  if (!body) throw new Error(`token block not found: ${blockRe}`);
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1]!, m[2]!]));
}
const light = tokens(/:root\s*\{([\s\S]*?)\n\}/);
const dark = { ...light, ...tokens(/prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([\s\S]*?)\n {2}\}/) };

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const luminance = (h: string) => {
  const [r, g, b] = rgb(h).map((c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

// [what, text token or #hex, background token or #hex, minimum ratio]
const TEXT = 4.5;
const UI = 3;
const PAIRS: [string, string, string, number][] = [
  ["primary button", "brand-ink", "brand", TEXT],
  ["primary button hover", "brand-ink", "brand-hover", TEXT],
  ["secondary button", "ink", "surface", TEXT],
  ["secondary button hover", "ink", "surface-2", TEXT],
  ["danger button", "danger", "surface", TEXT],
  ["danger button hover", "danger", "danger-soft", TEXT],
  ["ghost button", "ink-2", "bg", TEXT],
  ["ghost button hover", "ink", "surface-2", TEXT],
  ["accent button", "#23180a", "accent-bright", TEXT],
  ["disabled button", "muted", "surface-2", TEXT],
  ["disabled ghost button", "muted", "bg", TEXT],
  ["chip", "ink-2", "surface-2", TEXT],
  ["chip count", "muted", "surface-2", TEXT],
  ["active chip", "brand-ink", "brand", TEXT],
  ["removable filter chip", "brand", "brand-soft", TEXT],
  ["inactive tab", "muted", "bg", TEXT],
  ["nav link", "ink-2", "bg", TEXT],
  ["balance pill", "accent", "accent-soft", TEXT],
  ["accent text on page", "accent", "bg", TEXT],
  ["accent text on card (KSC unit)", "accent", "surface", TEXT],
  ["muted text on page", "muted", "bg", TEXT],
  ["muted text on card", "muted", "surface", TEXT],
  ["keyboard hint", "muted", "surface-2", TEXT],
  ["selected suggestion", "ink", "surface-2", TEXT],
  ["toast icon", "success", "success-soft", TEXT],
  ["balance going up", "success", "accent-soft", TEXT],
  ["notification counter", "danger-ink", "danger", TEXT],
  ["badge info", "info", "info-soft", TEXT],
  ["badge success", "success", "success-soft", TEXT],
  ["badge warning", "warning", "warning-soft", TEXT],
  ["badge danger", "danger", "danger-soft", TEXT],
  ["unselected rating star", "star-off", "surface", UI],
];

describe.each([["light", light], ["dark", dark]] as const)("%s theme contrast", (_name, t) => {
  const value = (v: string) => {
    const resolved = v.startsWith("#") ? v : t[v];
    if (!resolved) throw new Error(`unknown token --${v}`);
    return resolved;
  };
  it.each(PAIRS)("%s", (_what, fg, bg, min) => {
    expect(contrast(value(fg), value(bg))).toBeGreaterThanOrEqual(min);
  });
});

describe("disabled buttons", () => {
  it("use explicit colours instead of fading the text with opacity", () => {
    const rule = css.match(/\.btn:disabled\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).not.toMatch(/opacity/);
    expect(css).toMatch(/\.btn:disabled:not\(\[aria-busy\]\)\s*\{[^}]*color:\s*var\(--muted\)/);
  });
});
