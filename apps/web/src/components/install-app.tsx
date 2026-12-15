"use client";

import * as Popover from "@radix-ui/react-popover";
import { X } from "lucide-react";
import { useId, useState, useSyncExternalStore } from "react";
import {
  clearInstallPrompt,
  getInstallPromptServerSnapshot,
  getInstallPromptSnapshot,
  type InstallPrompt,
  subscribeInstallPrompt,
} from "./pwa-runtime";

export function useInstallPrompt() {
  const { installed, prompt } = useSyncExternalStore(
    subscribeInstallPrompt,
    getInstallPromptSnapshot,
    getInstallPromptServerSnapshot,
  );
  return { installed, prompt, clearPrompt: clearInstallPrompt };
}

export function InstallAppContent({
  prompt,
  clearPrompt,
  onDone,
}: {
  prompt: InstallPrompt | null;
  clearPrompt: () => void;
  onDone: () => void;
}) {
  const [hint, setHint] = useState("");
  const headingId = useId();
  return (
    <Popover.Portal>
      <Popover.Content
        align="end"
        sideOffset={8}
        collisionPadding={12}
        aria-labelledby={headingId}
        className="reader-popover z-50 w-80 max-w-[calc(100vw-24px)] rounded-lg bg-[var(--reader-surface)] p-4 font-sans text-sm text-[var(--reader-fg)] ring-1 ring-[var(--reader-border)] shadow-xl"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id={headingId} className="font-medium">
            Marginalia on your home screen
          </h2>
          <Popover.Close
            aria-label="Close install instructions"
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full hover:bg-[var(--reader-chip)]"
          >
            <X size={16} />
          </Popover.Close>
        </div>
        {hint && (
          <p role="status" className="mt-3 text-[var(--reader-fg)]">
            {hint}
          </p>
        )}
        {prompt ? (
          <button
            type="button"
            className="mt-3 min-h-11 rounded-full bg-[var(--reader-fg)] px-5 text-[var(--reader-bg)]"
            onClick={async () => {
              try {
                await prompt.prompt();
                await prompt.userChoice;
                onDone();
              } catch {
                setHint("Use your browser’s menu to install Marginalia.");
              } finally {
                clearPrompt();
              }
            }}
          >
            Install app
          </button>
        ) : (
          <div className="mt-2 space-y-2 text-[var(--reader-fg-soft)]">
            <p>
              <strong>iPhone or iPad:</strong> open in Safari, tap Share, then
              Add to Home Screen. Keep Open as Web App enabled if offered.
            </p>
            <p>
              <strong>Android or desktop:</strong> use Install app or Add to
              Home screen in your browser’s menu, if available.
            </p>
          </div>
        )}
        <p className="mt-3 text-xs leading-relaxed text-[var(--reader-muted)]">
          Unread articles and unfinished books open without a connection after
          they sync to this device. AI tools need a connection.
        </p>
      </Popover.Content>
    </Popover.Portal>
  );
}
