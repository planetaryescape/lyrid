"use client";

import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { ReaderSettings } from "@/lib/reader-settings";
import { type MarginMode, marginModeFor, measureGutter } from "./margin-mode";

/**
 * Which margin the reader is showing. Re-measured on resize, when the notes
 * pane docks or undocks, and whenever `layoutKey` changes (text settings,
 * article HTML), so notes never read a stale gutter.
 */
export function useMarginMode(
  containerRef: React.RefObject<HTMLElement | null>,
  ready: boolean,
  layoutKey: ReaderSettings,
): MarginMode {
  const [mode, setMode] = useState<MarginMode>("sheet");

  // biome-ignore lint/correctness/useExhaustiveDependencies: `layoutKey` asks for a re-measure
  useLayoutEffect(() => {
    const article = containerRef.current;
    if (!ready || !article) return;
    let frame = 0;
    const measure = () =>
      setMode(marginModeFor(window.innerWidth, measureGutter(article)));
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("resize", schedule);
    // The notes pane docks by setting an attribute on <html>.
    const attributes = new MutationObserver(schedule);
    attributes.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-notes-open", "data-reader-pane"],
    });
    const resize = new ResizeObserver(schedule);
    resize.observe(article);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", schedule);
      attributes.disconnect();
      resize.disconnect();
    };
  }, [containerRef, ready, layoutKey]);

  return mode;
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onStoreChange: () => void) {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return () => {};
  }
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener("change", onStoreChange);
  return () => query.removeEventListener("change", onStoreChange);
}

function getReducedMotionSnapshot() {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

function getReducedMotionServerSnapshot() {
  return false;
}

export function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    getReducedMotionServerSnapshot,
  );
}
