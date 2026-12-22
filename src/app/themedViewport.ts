import type { Viewport } from "next";

/**
 * Viewport des écrans qui suivent le thème du système (`data-themed`).
 * `viewportFit: cover` donne accès aux zones sûres utilisées par `.dock`.
 * Les couleurs recopient `--canvas` de globals.css.
 */
export const themedViewport: Viewport = {
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f5f6f8" },
    { media: "(prefers-color-scheme: dark)", color: "#0b1120" },
  ],
};
