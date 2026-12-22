"use client";

import { Fingerprint, LockKeyhole } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { authClient } from "@/lib/auth-client";
import {
  buildIosCallbackUrl,
  type IosHandoffParams,
  issueIosHandoffCode,
  parseIosHandoffParams,
} from "@/lib/ios-handoff";

export function IosPasskeySignIn({
  search,
  origin,
  onRedirect,
  autoStart = true,
}: {
  search?: string;
  origin?: string;
  onRedirect?: (url: string) => void;
  autoStart?: boolean;
}) {
  const [params, setParams] = useState<IosHandoffParams | null | undefined>(
    () => (search === undefined ? undefined : parseIosHandoffParams(search)),
  );
  const [hostLabel, setHostLabel] = useState(() => origin ?? "");
  const [busy, setBusy] = useState(false);
  const [returning, setReturning] = useState(false);
  const [error, setError] = useState("");
  const startedRef = useRef(false);

  useEffect(() => {
    if (search === undefined && typeof window !== "undefined") {
      setParams(parseIosHandoffParams(window.location.search));
    }
    if (!origin && typeof window !== "undefined") {
      setHostLabel(window.location.origin);
    }
  }, [search, origin]);

  const startPasskey = useCallback(
    async (active: IosHandoffParams, quiet: boolean) => {
      setBusy(true);
      if (!quiet) setError("");
      try {
        const result = await authClient.signIn.passkey();
        if (result?.error) {
          if (!quiet) {
            setError(
              "Passkey sign-in didn't finish. Try again, or close this window to use your password.",
            );
          }
          return;
        }
        const issued = await issueIosHandoffCode(active.challenge);
        if (!issued.ok) {
          setError(
            issued.kind === "refused"
              ? "This account can't open this reader. Ask the server operator, or close this window to use another account."
              : "Couldn't finish returning to the Lyrid app. Try again.",
          );
          return;
        }
        setReturning(true);
        const callbackUrl = buildIosCallbackUrl(issued.code, active.state);
        if (onRedirect) {
          onRedirect(callbackUrl);
        } else {
          window.location.assign(callbackUrl);
        }
      } catch {
        if (!quiet) {
          setError(
            "Passkeys aren't available here. Close this window and use your password instead.",
          );
        }
      } finally {
        setBusy(false);
      }
    },
    [onRedirect],
  );

  useEffect(() => {
    if (!autoStart || !params || startedRef.current) return;
    startedRef.current = true;
    void startPasskey(params, true);
  }, [autoStart, params, startPasskey]);

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="auth-screen bg-[var(--reader-bg)] text-[var(--reader-fg)]"
    >
      <div className="w-full max-w-sm">
        <p className="font-serif text-2xl mb-10">Lyrid</p>
        <LockKeyhole size={24} className="mb-4 text-[var(--reader-muted)]" />
        <h1 className="font-serif text-3xl mb-3">Sign in to Lyrid</h1>
        {hostLabel && (
          <p className="text-xs text-[var(--reader-muted)] mb-3 break-all">
            {hostLabel}
          </p>
        )}
        {params === undefined ? (
          <p role="status" className="text-sm text-[var(--reader-muted)]">
            Preparing passkey sign-in…
          </p>
        ) : params === null ? (
          <p role="alert" className="text-sm text-[var(--reader-danger)]">
            This sign-in request isn't valid. Close this window and try again
            from the Lyrid app.
          </p>
        ) : (
          <>
            <p className="text-sm text-[var(--reader-muted)] mb-7">
              {returning
                ? "Returning to the Lyrid app…"
                : "Use your passkey for this server to sign in to the Lyrid app."}
            </p>
            <button
              type="button"
              disabled={busy || returning}
              className="app-button w-full mb-4"
              onClick={() => void startPasskey(params, false)}
            >
              <Fingerprint size={20} />
              {returning
                ? "Opening Lyrid…"
                : busy
                  ? "Signing in…"
                  : "Continue with a passkey"}
            </button>
            {error && (
              <p role="alert" className="text-sm text-[var(--reader-danger)]">
                {error}
              </p>
            )}
          </>
        )}
      </div>
    </main>
  );
}
