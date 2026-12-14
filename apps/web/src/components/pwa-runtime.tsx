"use client";

import { useEffect } from "react";

/** VisualViewport handles iOS keyboards, which do not resize the layout viewport. */
export function PwaRuntime() {
  useEffect(() => {
    const viewport = window.visualViewport;
    const measure = () => {
      // Pinch zoom must not be mistaken for an on-screen keyboard.
      if (viewport && viewport.scale !== 1) return;
      const height = viewport?.height ?? window.innerHeight;
      const top = viewport?.offsetTop ?? 0;
      const root = document.documentElement;
      root.style.setProperty("--app-viewport-height", `${height}px`);
      root.style.setProperty("--app-viewport-top", `${top}px`);
      root.style.setProperty(
        "--app-keyboard-inset",
        `${Math.max(0, window.innerHeight - height - top)}px`,
      );
    };
    measure();
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    window.addEventListener("resize", measure);
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      // Failure doesn't block reading or falsely report that offline support is ready.
      void navigator.serviceWorker
        .register("/sw.js", { updateViaCache: "none" })
        .catch(() => {});
    }
    return () => {
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, []);
  return null;
}
