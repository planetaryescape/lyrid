"use client";

import { useEffect } from "react";

export interface InstallPrompt extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

declare global {
  interface WindowEventMap {
    beforeinstallprompt: InstallPrompt;
  }
}

export interface InstallPromptSnapshot {
  installed: boolean;
  prompt: InstallPrompt | null;
}

const SERVER_SNAPSHOT: InstallPromptSnapshot = {
  installed: false,
  prompt: null,
};

let snapshot: InstallPromptSnapshot = SERVER_SNAPSHOT;
const listeners = new Set<() => void>();
let attachmentCount = 0;
let detachListeners: (() => void) | null = null;

function emit() {
  for (const listener of listeners) listener();
}

function updateSnapshot(next: InstallPromptSnapshot) {
  if (
    snapshot.installed === next.installed &&
    snapshot.prompt === next.prompt
  ) {
    return;
  }
  snapshot = next;
  emit();
}

function acquireInstallListeners() {
  attachmentCount += 1;
  if (attachmentCount === 1 && typeof window !== "undefined") {
    const standalone = window.matchMedia?.("(display-mode: standalone)");
    const syncDisplayMode = () => {
      updateSnapshot({
        installed: Boolean(standalone?.matches),
        prompt: snapshot.prompt,
      });
    };
    const onBeforeInstallPrompt = (event: InstallPrompt) => {
      event.preventDefault();
      updateSnapshot({ installed: snapshot.installed, prompt: event });
    };
    const onAppInstalled = () => {
      updateSnapshot({ installed: true, prompt: null });
    };
    syncDisplayMode();
    standalone?.addEventListener("change", syncDisplayMode);
    window.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
    window.addEventListener("appinstalled", onAppInstalled);
    detachListeners = () => {
      standalone?.removeEventListener("change", syncDisplayMode);
      window.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      window.removeEventListener("appinstalled", onAppInstalled);
      detachListeners = null;
    };
  }
  return () => {
    attachmentCount = Math.max(0, attachmentCount - 1);
    if (attachmentCount === 0) {
      detachListeners?.();
    }
  };
}

export function subscribeInstallPrompt(listener: () => void) {
  listeners.add(listener);
  const release = acquireInstallListeners();
  return () => {
    listeners.delete(listener);
    release();
  };
}

export function getInstallPromptSnapshot() {
  return snapshot;
}

export function getInstallPromptServerSnapshot() {
  return SERVER_SNAPSHOT;
}

export function clearInstallPrompt() {
  updateSnapshot({ installed: snapshot.installed, prompt: null });
}

export function PwaRuntime() {
  useEffect(() => {
    const releaseInstall = acquireInstallListeners();
    const viewport = window.visualViewport;
    let lastHeight = Number.NaN;
    let lastTop = Number.NaN;
    let lastInset = Number.NaN;
    let frame = 0;

    const measure = () => {
      if (viewport && viewport.scale !== 1) return;
      const height = viewport?.height ?? window.innerHeight;
      const top = viewport?.offsetTop ?? 0;
      const inset = Math.max(0, window.innerHeight - height - top);
      const root = document.documentElement;
      if (height !== lastHeight) {
        lastHeight = height;
        root.style.setProperty("--app-viewport-height", `${height}px`);
      }
      if (top !== lastTop) {
        lastTop = top;
        root.style.setProperty("--app-viewport-top", `${top}px`);
      }
      if (inset !== lastInset) {
        lastInset = inset;
        root.style.setProperty("--app-keyboard-inset", `${inset}px`);
      }
    };

    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };

    measure();
    viewport?.addEventListener("resize", schedule);
    viewport?.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      void navigator.serviceWorker
        .register("/sw.js", { updateViaCache: "none" })
        .catch(() => {});
    }
    return () => {
      cancelAnimationFrame(frame);
      viewport?.removeEventListener("resize", schedule);
      viewport?.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      releaseInstall();
    };
  }, []);
  return null;
}
