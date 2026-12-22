/**
 * @vitest-environment node
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const css = readFileSync(path.resolve(import.meta.dirname, "globals.css"), "utf8");

/** Variables hexadécimales du premier bloc qui suit `selector`. */
function tokensOf(selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  const block = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries(
    [...block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6});/g)].map((m) => [m[1], m[2]]),
  );
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const channel = parseInt(hex.slice(i, i + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

const themes = {
  sombre: tokensOf(":root {"),
  clair: tokensOf(":root:has([data-themed]) {"),
};

/** [texte, fond] : WCAG AA, 4,5:1. */
const TEXT_PAIRS = [
  ["ink", "canvas"],
  ["ink", "surface"],
  ["ink", "sunken"],
  ["ink-muted", "canvas"],
  ["ink-muted", "surface"],
  ["ink-muted", "sunken"],
  ["accent-text", "canvas"],
  ["accent-text", "surface"],
  ["accent-text", "accent-soft"],
  ["on-accent", "accent"],
  ["on-accent", "accent-hover"],
  ["on-rec", "rec"],
  ["danger", "danger-soft"],
  ["warn", "warn-soft"],
  ["ok", "ok-soft"],
  ["info", "info-soft"],
  ["ok", "canvas"],
  ["danger", "canvas"],
];

/** Contours de champs et de boutons, focus : 3:1. */
const UI_PAIRS = [
  ["control", "canvas"],
  ["control", "surface"],
  ["accent-text", "canvas"],
];

describe.each(Object.entries(themes))("contrastes du thème %s", (_name, tokens) => {
  it.each(TEXT_PAIRS)("texte %s sur %s", (fg, bg) => {
    expect(contrast(tokens[fg], tokens[bg])).toBeGreaterThanOrEqual(4.5);
  });

  it.each(UI_PAIRS)("contour %s sur %s", (fg, bg) => {
    expect(contrast(tokens[fg], tokens[bg])).toBeGreaterThanOrEqual(3);
  });
});

it("les deux thèmes définissent les mêmes tokens", () => {
  expect(Object.keys(themes.clair).sort()).toEqual(Object.keys(themes.sombre).sort());
});
