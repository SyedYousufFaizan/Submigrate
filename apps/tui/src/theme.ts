// Colors for the terminal app. Text colors are always set explicitly (OpenTUI's default is white), so they follow the
// terminal's reported light/dark mode; while the mode is unknown we assume dark. Accents are mid-tone so they read on both.
import type { Tone } from "./text";

export type ThemeName = "dark" | "light";
export type Palette = Record<Tone, string> & { border: string; borderFocus: string };

export const PALETTES: Record<ThemeName, Palette> = {
  dark: {
    text: "#e6edf3",
    dim: "#8b949e",
    accent: "#58a6ff",
    ok: "#3fb950",
    warn: "#d29922",
    err: "#f85149",
    info: "#39c5cf",
    border: "#586069",
    borderFocus: "#58a6ff",
  },
  light: {
    text: "#1f2328",
    dim: "#656d76",
    accent: "#0969da",
    ok: "#1a7f37",
    warn: "#9a6700",
    err: "#cf222e",
    info: "#1b7c83",
    border: "#8c959f",
    borderFocus: "#0969da",
  },
};

export const paletteFor = (mode: ThemeName | null | undefined): Palette => PALETTES[mode === "light" ? "light" : "dark"];
