// Osmo's design tokens, as the overlay uses them.

import type { OverlayTheme } from "./types";

export interface ThemeTokens {
  background: string;
  foreground: string;
  muted: string;
  border: string;
  /** Opacity of pill and card backgrounds. */
  surfaceAlpha: number;
  keycap: string;
  keycapEdge: string;
}

export const THEMES: Record<OverlayTheme, ThemeTokens> = {
  dark: {
    background: "#111111",
    foreground: "#ededed",
    muted: "#a1a1a1",
    border: "rgba(255,255,255,0.08)",
    surfaceAlpha: 0.92,
    keycap: "#202024",
    keycapEdge: "#2c2c33",
  },
  light: {
    background: "#ffffff",
    foreground: "#171717",
    muted: "#666666",
    border: "rgba(0,0,0,0.08)",
    surfaceAlpha: 0.92,
    keycap: "#f7f7f8",
    keycapEdge: "#e4e4e7",
  },
};

/** Osmo's indigo, darkest to lightest. */
export const INDIGO = ["#4338ca", "#6366f1", "#818cf8", "#a5b4fc", "#dfe3ff"] as const;
/** Right clicks get a warm tone so they never read as a left click. */
export const AMBER = ["#b45309", "#f59e0b", "#fbbf24", "#fde68a"] as const;

export const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
export const RADIUS = 8;
export const RADIUS_SMALL = 3;

export const themeTokens = (theme: OverlayTheme | undefined): ThemeTokens => THEMES[theme === "light" ? "light" : "dark"];
