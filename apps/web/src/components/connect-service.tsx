"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { useQuery } from "convex/react";
import Link from "next/link";
import type { ReactNode } from "react";
import { useNativeReader } from "@/lib/ios-reader";
import { primaryControl, textControl } from "./settings-controls";

/** The iPhone app has its own settings and offline models, so it never needs this. */
export function useServiceNeeded(canConnect = true) {
  const native = useNativeReader();
  const capabilities = useQuery(
    api.providerCredentials.capabilities,
    canConnect ? {} : "skip",
  );
  return !native && capabilities?.text === false;
}

/** Opens beside the page so a question or draft is still there afterwards. */
export function ConnectService({ onDismiss }: { onDismiss?: () => void }) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[14px] leading-relaxed text-[var(--ink)]"
    >
      <span>Connect an AI service to use this.</span>
      <Link
        href="/account/services#ai-providers"
        target="_blank"
        rel="noreferrer"
        className={primaryControl}
      >
        Connect a service
      </Link>
      {onDismiss && (
        <button type="button" onClick={onDismiss} className={textControl}>
          Not now
        </button>
      )}
    </div>
  );
}

/** An AI feature's failure, or the way to connect a service when that is the reason. */
export function AiFailure({ children }: { children: ReactNode }) {
  return useServiceNeeded() ? <ConnectService /> : children;
}
