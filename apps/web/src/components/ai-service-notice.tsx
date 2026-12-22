"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { useQuery } from "convex/react";
import { useCallback, useMemo, useState } from "react";
import { useNativeReader } from "@/lib/ios-reader";
import { SuggestionNote } from "./suggestion-note";

const DISMISSED_KEY = "lyrid.aiServiceNoticeDismissed";

function readDismissed() {
  try {
    return window.localStorage.getItem(DISMISSED_KEY) === "true";
  } catch {
    return false;
  }
}

function writeDismissed() {
  try {
    window.localStorage.setItem(DISMISSED_KEY, "true");
  } catch {
    return;
  }
}

/** The notice for a reader with no AI service, until they put it away on this device. */
export function useAiServiceNotice() {
  const native = useNativeReader();
  const capabilities = useQuery(api.providerCredentials.capabilities, {});
  const [dismissed, setDismissed] = useState(readDismissed);
  const dismiss = useCallback(() => {
    writeDismissed();
    setDismissed(true);
  }, []);
  const shown = capabilities?.text === false && !native && !dismissed;
  return useMemo(
    () => (shown ? <AiServiceNotice onDismiss={dismiss} /> : undefined),
    [shown, dismiss],
  );
}

function AiServiceNotice({ onDismiss }: { onDismiss: () => void }) {
  return (
    <SuggestionNote sentence="No AI service is connected, so this article has no margin notes or summary. You can still read, highlight and write notes.">
      <a
        href="/account/services#ai-providers"
        className="inline-flex min-h-11 items-center text-sm text-[var(--reader-fg)] underline underline-offset-4"
      >
        Connect a service
      </a>
      <button
        type="button"
        onClick={onDismiss}
        className="inline-flex min-h-11 items-center text-sm text-[var(--reader-fg-soft)]"
      >
        Don’t show again
      </button>
    </SuggestionNote>
  );
}
