"use client";

import { Fingerprint, LockKeyhole } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { authClient } from "@/lib/auth-client";
import {
  buildIosCallbackUrl,
  checkIosHandoffCapabilities,
  type IosHandoffAvailability,
  type IosHandoffParams,
  issueIosHandoffCode,
  parseIosHandoffParams,
} from "@/lib/ios-handoff";

function isCancelledPasskeyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name =
    "name" in error && typeof error.name === "string" ? error.name : "";
  const code =
    "code" in error && typeof error.code === "string" ? error.code : "";
  if (
    name === "AbortError" ||
    name === "NotAllowedError" ||
    code === "ERROR_CEREMONY_ABORTED"
  ) {
    return true;
  }
  if (code === "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY") {
    const cause = "cause" in error ? error.cause : undefined;
    if (cause && typeof cause === "object") {
      return isCancelledPasskeyError(cause);
    }
    return true;
  }
  return false;
}

export function IosPasskeySignIn({
  search,
  origin,
  onRedirect,
  initialAvailability,
}: {
  search?: string;
  origin?: string;
  onRedirect?: (url: string) => void;
  initialAvailability?: IosHandoffAvailability;
}) {
  const [params, setParams] = useState<IosHandoffParams | null | undefined>(
    () => (search === undefined ? undefined : parseIosHandoffParams(search)),
  );
  const [availability, setAvailability] = useState<
    IosHandoffAvailability | "checking"
  >(() => initialAvailability ?? "checking");
  const [hostLabel, setHostLabel] = useState(() => origin ?? "");
  const [busy, setBusy] = useState(false);
  const [returning, setReturning] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (search === undefined && typeof window !== "undefined") {
      setParams(parseIosHandoffParams(window.location.search));
    }
    if (!origin && typeof window !== "undefined") {
      setHostLabel(window.location.origin);
    }
  }, [search, origin]);

  useEffect(() => {
    if (initialAvailability !== undefined || !params) return;
    let active = true;
    void checkIosHandoffCapabilities().then((result) => {
      if (active) setAvailability(result);
    });
    return () => {
      active = false;
    };
  }, [initialAvailability, params]);

  const startPasskey = useCallback(
    async (active: IosHandoffParams) => {
      setBusy(true);
      setError("");
      try {
        const result = await authClient.signIn.passkey();
        if (result?.error) {
          if (!isCancelledPasskeyError(result.error)) {
            setError(
              "Passkey sign-in didn't finish. Try again, or close this window to use your password.",
            );
          }
          return;
        }
        const issued = await issueIosHandoffCode(active.challenge);
        if (!issued.ok) {
          if (issued.kind === "disabled") {
            setAvailability("disabled");
            return;
          }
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
      } catch (caught) {
        if (!isCancelledPasskeyError(caught)) {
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
        {params === undefined ||
        (params !== null && availability === "checking") ? (
          <p role="status" className="text-sm text-[var(--reader-muted)]">
            Preparing passkey sign-in…
          </p>
        ) : params === null ? (
          <p role="alert" className="text-sm text-[var(--reader-danger)]">
            This sign-in request isn't valid. Close this window and try again
            from the Lyrid app.
          </p>
        ) : availability === "disabled" ? (
          <p role="alert" className="text-sm text-[var(--reader-danger)]">
            Browser passkey sign-in isn't available on this server. Close this
            window and sign in directly in the Lyrid app or with your password.
          </p>
        ) : (
          <>
            <p className="text-sm text-[var(--reader-muted)] mb-3">
              {returning
                ? "Returning to the Lyrid app…"
                : "Use your passkey for this server to sign in to the Lyrid app."}
            </p>
            {!returning && (
              <p className="text-xs text-[var(--reader-muted)] mb-7">
                Only continue if you just started signing in from the Lyrid app.
              </p>
            )}
            <button
              type="button"
              disabled={busy || returning}
              className="app-button w-full mb-4"
              onClick={() => void startPasskey(params)}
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
