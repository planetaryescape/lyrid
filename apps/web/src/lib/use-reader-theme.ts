"use client";
import {
  desiredColorScheme,
  type ReaderSettings,
  resolveReaderTheme,
} from "@planetaryescape/reader";
import { useTheme } from "next-themes";
import { useEffect } from "react";

/**
 * Applies the reader theme to <html> and keeps the app's light/dark mode in
 * step with it, so Lyrid's own dark-mode rules follow the reader theme.
 */
export function useReaderTheme(settings: ReaderSettings) {
  const { theme, resolvedTheme, setTheme } = useTheme();

  useEffect(() => {
    const desired = desiredColorScheme(settings.theme);
    if (theme !== desired) setTheme(desired);
  }, [settings.theme, theme, setTheme]);

  // The theme stays on <html> when a screen unmounts. The package's hook takes it
  // off, which flashes the light default until the next screen puts one back.
  useEffect(() => {
    const html = document.documentElement;
    html.dataset.readerTheme = resolveReaderTheme(
      settings.theme,
      resolvedTheme === "dark" ? "dark" : "light",
    );
    html.dataset.pen = settings.pen;
    html.dataset.highlighter = settings.highlighter;
  }, [settings.theme, settings.pen, settings.highlighter, resolvedTheme]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read computed --reader-bg after theme changes
  useEffect(() => {
    const bg = getComputedStyle(document.documentElement)
      .getPropertyValue("--reader-bg")
      .trim();
    if (!bg) return;
    const metas = document.querySelectorAll<HTMLMetaElement>(
      'meta[name="theme-color"]',
    );
    if (metas.length === 0) {
      const meta = document.createElement("meta");
      meta.name = "theme-color";
      meta.content = bg;
      document.head.appendChild(meta);
      return;
    }
    for (const meta of metas) {
      meta.content = bg;
    }
  }, [settings.theme, resolvedTheme]);
}
