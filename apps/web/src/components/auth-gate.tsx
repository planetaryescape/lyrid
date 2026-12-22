"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import type { ConvexReactClient } from "convex/react";
import { useConvexAuth, useQuery } from "convex/react";
import { Fingerprint, LockKeyhole } from "lucide-react";
import { usePathname } from "next/navigation";
import {
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { AuthPasswordField } from "@/components/auth-password-field";
import { LegalFooter } from "@/components/legal-footer";
import { OfflineStatusBanner } from "@/components/offline-status-banner";
import { OwnerOnboardingGate } from "@/components/owner-onboarding-gate";
import { OwnerRegistration } from "@/components/owner-registration";
import { PageGoalCelebration } from "@/components/page-goal";
import { ReaderOpening } from "@/components/reader-opening";
import { ReaderServer } from "@/components/reader-server";
import { SelfHostChoice } from "@/components/self-host-choice";
import { StartupWait } from "@/components/startup-wait";
import { UnclaimedReader } from "@/components/unclaimed-reader";
import { authClient } from "@/lib/auth-client";
import {
  type RegistrationIssue,
  registrationFailure,
  registrationPasswordIssue,
} from "@/lib/auth-registration";
import { rearmAuth } from "@/lib/auth-retry";
import { OfflineProvider, signOutAndClearOffline } from "@/lib/offline/context";
import { idbOfflineStore, readOfflineSessionHint } from "@/lib/offline/db";
import type { OfflineSession } from "@/lib/offline/types";
import { useIsOnline } from "@/lib/offline/use-is-online";
import {
  LINE_HEIGHTS,
  MAX_WIDTHS,
  TYPEFACE_FAMILIES,
  useReaderSettings,
} from "@/lib/reader-settings";
import { useReaderTheme } from "@/lib/use-reader-theme";

function preloadShell() {
  return Promise.allSettled([
    import("@/components/note-editor"),
    import("@/components/site-header"),
    import("@/components/desk/desk"),
    import("@/components/idea-map"),
  ]);
}

export const ALREADY_SIGNED_IN = "You're already signed in.";

export interface FragmentTokens {
  invite: string;
  setup: string;
}

/**
 * Takes the #setup= token, or an #invite= from an older link, and removes the
 * fragment, keeping the path and query, so neither lingers in history. An old
 * invite only opens the sign-up form.
 */
export function takeFragmentTokens(
  win: Pick<Window, "location" | "history">,
): FragmentTokens {
  const params = new URLSearchParams(win.location.hash.slice(1));
  if (params.has("invite") || params.has("setup"))
    win.history.replaceState(
      null,
      "",
      win.location.pathname + win.location.search,
    );
  return {
    invite: params.get("invite") ?? "",
    setup: params.get("setup") ?? "",
  };
}

export function AuthGate({
  children,
  convexClient = null,
}: {
  children: ReactNode;
  convexClient?: ConvexReactClient | null;
}) {
  const { settings } = useReaderSettings();
  useReaderTheme(settings);
  const pathname = usePathname();
  // Only these static notices are public; every reading route stays gated.
  if (
    pathname === "/support" ||
    pathname === "/privacy" ||
    pathname === "/terms" ||
    pathname === "/help/deep-study" ||
    pathname === "/ios" ||
    pathname === "/ios/sign-in" ||
    /^\/shared\/[^/]+$/.test(pathname)
  )
    return children;
  return (
    <ReaderAccessGate convexClient={convexClient}>{children}</ReaderAccessGate>
  );
}

const RECONNECT_EVERY_MS = 10_000;
const OPEN_SAVED_COPY_AFTER_MS = 6_000;

function ReaderAccessGate({
  children,
  convexClient,
}: {
  children: ReactNode;
  convexClient: ConvexReactClient | null;
}) {
  const pathname = usePathname();
  const { settings } = useReaderSettings();
  const { isAuthenticated, isLoading } = useConvexAuth();
  const isOnline = useIsOnline();
  const [cachedSession, setCachedSession] = useState<OfflineSession | null>(
    null,
  );
  useEffect(() => setCachedSession(readOfflineSessionHint()), []);
  // Better Auth's own answer: a session here while Convex says signed out
  // means a token fetch failed, not that the reader signed out
  const { data: session, refetch } = authClient.useSession();
  const stalled = !isLoading && !isAuthenticated && Boolean(session);
  const retryStartup = useCallback(() => {
    rearmAuth();
    // A failed session check comes back through useSession's error, which
    // keeps the wait (and its bound) running
    refetch().catch(() => {});
  }, [refetch]);
  const reader = useQuery(
    api.auth.currentReader,
    isAuthenticated ? {} : "skip",
  );
  const cachedEmail = cachedSession?.email;
  const cachedReaderId = cachedSession?.readerId;
  const liveReaderSession = useMemo<OfflineSession | null>(() => {
    if (!isAuthenticated || !reader) return null;
    const readerId = reader.isOwner
      ? "default_user"
      : (session?.user?.id ??
        (cachedReaderId && cachedEmail === reader.email
          ? cachedReaderId
          : reader.email));
    return {
      readerId,
      isOwner: reader.isOwner,
      email: reader.email,
      name: reader.name,
      lastVerifiedAt: Date.now(),
    };
  }, [isAuthenticated, reader, session?.user?.id, cachedEmail, cachedReaderId]);
  useEffect(() => {
    if (liveReaderSession) {
      setCachedSession(liveReaderSession);
      return;
    }
    const explicitlySignedOut =
      isOnline &&
      ((!isLoading && !isAuthenticated && !session) ||
        (isAuthenticated && reader === null));
    if (explicitlySignedOut && cachedSession) {
      setCachedSession(null);
      void idbOfflineStore.clearLibrary().catch(() => {});
    }
  }, [
    liveReaderSession,
    isOnline,
    isLoading,
    isAuthenticated,
    session,
    reader,
    cachedSession,
  ]);
  // Stripped on every load, signed in or not; only sign-up uses them
  const [fragment, setFragment] = useState<FragmentTokens | null>(null);
  const fragmentCaptured = useRef(false);
  useEffect(() => {
    if (fragmentCaptured.current) return;
    fragmentCaptured.current = true;
    setFragment(takeFragmentTokens(window));
  }, []);
  const checked = useRef(false);
  useEffect(() => {
    if (!fragment || isLoading) return;
    if (!checked.current && isAuthenticated && fragment.invite)
      toast(ALREADY_SIGNED_IN);
    checked.current = true;
    if (isAuthenticated) setFragment(null);
  }, [fragment, isLoading, isAuthenticated]);
  const openedOffline = useRef(false);
  if (liveReaderSession) openedOffline.current = false;
  const [unreachable, setUnreachable] = useState(false);
  const waitingForSession =
    liveReaderSession === null && cachedSession !== null;
  useEffect(() => {
    setUnreachable(false);
    if (!waitingForSession) return;
    const timer = window.setTimeout(
      () => setUnreachable(true),
      OPEN_SAVED_COPY_AFTER_MS,
    );
    return () => window.clearTimeout(timer);
  }, [waitingForSession]);
  const canUnlockOffline =
    cachedSession !== null &&
    !(isAuthenticated && reader === null) &&
    (!isOnline || unreachable || openedOffline.current);
  useEffect(() => {
    if (!isOnline || liveReaderSession || !canUnlockOffline) return;
    retryStartup();
    const timer = window.setInterval(retryStartup, RECONNECT_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [isOnline, liveReaderSession, canUnlockOffline, retryStartup]);
  const openReader =
    liveReaderSession ?? (canUnlockOffline ? cachedSession : null);
  if (openReader) {
    if (!liveReaderSession) openedOffline.current = true;
    return (
      <OfflineProvider
        key={openReader.readerId}
        client={convexClient}
        reader={openReader}
        offlineMode={!liveReaderSession}
        preloadShell={preloadShell}
      >
        <OwnerOnboardingGate owner={liveReaderSession?.isOwner ?? false}>
          {children}
        </OwnerOnboardingGate>
        {liveReaderSession && <PageGoalCelebration />}
        <OfflineStatusBanner />
      </OfflineProvider>
    );
  }
  if (stalled) return <Reconnect />;
  if (isLoading || (isAuthenticated && reader === undefined)) {
    const readerRoute = pathname.startsWith("/read/");
    return (
      <StartupWait
        phase={isLoading ? "session" : "reader"}
        onRetry={retryStartup}
        opening={(slow) =>
          readerRoute ? (
            <>
              <ReaderOpening
                articleId="auth-pending"
                title=""
                label="Opening your reader…"
                columnStyle={
                  {
                    maxWidth: MAX_WIDTHS[settings.width],
                    "--reader-font": TYPEFACE_FAMILIES[settings.typeface],
                    "--reader-size": `${settings.size / 16}rem`,
                    "--reader-leading": LINE_HEIGHTS[settings.spacing],
                  } as CSSProperties
                }
              />
              {slow && (
                <button
                  type="button"
                  className="fixed bottom-6 left-6 text-sm underline"
                  onClick={() => window.location.reload()}
                >
                  Try again
                </button>
              )}
            </>
          ) : (
            <main id="main-content" tabIndex={-1} className="auth-screen">
              <p role="status">Opening your reader…</p>
              {slow && (
                <button
                  type="button"
                  className="mt-6 text-sm underline decoration-[var(--pencil-rule)] underline-offset-4"
                  onClick={() => window.location.reload()}
                >
                  Try again
                </button>
              )}
            </main>
          )
        }
      />
    );
  }
  if (isAuthenticated)
    return (
      <main id="main-content" tabIndex={-1} className="auth-screen">
        <div className="w-full max-w-sm">
          <p className="font-serif text-2xl mb-10">Lyrid</p>
          <h1 className="font-serif text-3xl mb-3">No access right now</h1>
          <p className="text-sm text-[var(--reader-muted)] mb-7">
            This account can't open the reader. The owner may have turned it
            off. Sign out to use a different account.
          </p>
          <button
            className="app-button w-full"
            onClick={() => void signOutAndClearOffline()}
          >
            Sign out
          </button>
        </div>
      </main>
    );
  return <SignIn fragment={fragment} />;
}

/** How long a reconnect waits before trying by itself. */
const AUTO_RETRY_MS = 3_000;

/**
 * Signed in, but the library connection lost its token (a deploy switching
 * over, a sleeping laptop, a dropped network). Tries once by itself, then
 * offers to, rather than asking the reader to sign in again.
 */
// The screen remounts each time a retry fails, so the count lives outside it
let autoRetries = 0;
const MAX_AUTO_RETRIES = 2;
const RELOAD_KEY = "marginalia:reconnect-reload";
const RELOAD_EVERY_MS = 60_000;

/**
 * Re-arming Convex auth fixes a token lost in passing; a page whose
 * connection stays refused after that recovers on a full reload (seen live
 * after a deploy). Reloads at most once a minute, so it can never loop.
 */
export function reloadOnce(
  storage: Pick<Storage, "getItem" | "setItem"> = sessionStorage,
  reload: () => void = () => window.location.reload(),
  now = Date.now(),
): boolean {
  let last = 0;
  try {
    last = Number(storage.getItem(RELOAD_KEY) ?? 0);
  } catch {}
  if (now - last < RELOAD_EVERY_MS) return false;
  try {
    storage.setItem(RELOAD_KEY, String(now));
  } catch {}
  reload();
  return true;
}

function Reconnect() {
  useEffect(() => {
    const timer = setTimeout(() => {
      if (autoRetries < MAX_AUTO_RETRIES) {
        autoRetries++;
        rearmAuth();
      } else reloadOnce();
    }, AUTO_RETRY_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <main id="main-content" tabIndex={-1} className="auth-screen">
      <div className="w-full max-w-sm">
        <p className="font-serif text-2xl mb-10">Lyrid</p>
        <p role="status" className="text-sm text-[var(--reader-muted)] mb-7">
          Reconnecting to your library…
        </p>
        <button
          type="button"
          className="app-button w-full"
          onClick={() => window.location.reload()}
        >
          Try again
        </button>
        {/* If the library keeps refusing this session, signing in afresh is the way out */}
        <button
          type="button"
          className="mt-4 w-full text-sm text-[var(--reader-muted)] underline decoration-[var(--pencil-rule)] underline-offset-4"
          onClick={() => void signOutAndClearOffline()}
        >
          Sign out
        </button>
      </div>
    </main>
  );
}

function SignIn({ fragment }: { fragment: FragmentTokens | null }) {
  const availability = useQuery(api.ownerSetup.availability, {});
  const [setup, setSetup] = useState("");
  const [joining, setJoining] = useState(false);
  const [passwordForm, setPasswordForm] = useState(false);
  const [factor, setFactor] = useState(false);
  const [backup, setBackup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [errorField, setErrorField] =
    useState<RegistrationIssue["field"]>(null);
  const emailErrorId = useId();
  const codeErrorId = useId();
  const formErrorId = useId();
  useEffect(() => {
    if (!fragment) return;
    if (fragment.setup) setSetup(fragment.setup);
    else if (fragment.invite) setJoining(true);
    if (fragment.setup || fragment.invite) setPasswordForm(true);
  }, [fragment]);
  const signUpsOpen = availability?.signUpsOpen === true;
  const signingUp = joining && signUpsOpen;
  useEffect(() => {
    if (!passwordForm || signingUp || factor) return;
    if (
      typeof PublicKeyCredential === "undefined" ||
      typeof PublicKeyCredential.isConditionalMediationAvailable !== "function"
    )
      return;
    let active = true;
    void PublicKeyCredential.isConditionalMediationAvailable()
      .then((available) => {
        if (!active || !available) return;
        return authClient.signIn.passkey({ autoFill: true });
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [passwordForm, signingUp, factor]);
  const formRef = useRef<HTMLFormElement>(null);
  const passkeyRef = useRef<HTMLButtonElement>(null);
  const step = signingUp
    ? "join"
    : factor
      ? backup
        ? "recovery"
        : "authenticator"
      : passwordForm
        ? "password"
        : "passkey";
  const previousStep = useRef(step);
  useEffect(() => {
    // Move focus only when the reader changes steps, not on load or errors.
    if (previousStep.current === step) return;
    previousStep.current = step;
    const target =
      formRef.current?.querySelector<HTMLInputElement>("input") ??
      passkeyRef.current;
    target?.focus();
  }, [step]);
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const showIssue = (issue: RegistrationIssue) => {
      setError(issue.message);
      setErrorField(issue.field);
      if (issue.field)
        form
          .querySelector<HTMLInputElement>(`input[name="${issue.field}"]`)
          ?.focus();
    };
    if (signingUp && !factor) {
      const issue = registrationPasswordIssue(
        String(fields.get("password") ?? ""),
      );
      if (issue) {
        showIssue(issue);
        return;
      }
    }
    setBusy(true);
    setError("");
    setErrorField(null);
    try {
      if (factor) {
        const code = String(fields.get("code") ?? "").trim();
        const result = backup
          ? await authClient.twoFactor.verifyBackupCode({ code })
          : await authClient.twoFactor.verifyTotp({ code });
        if (result.error) {
          setError(
            "That code wasn't accepted. Try a fresh code or a recovery code.",
          );
          return;
        }
      } else {
        const email = String(fields.get("email") ?? "").trim();
        const password = String(fields.get("password") ?? "");
        const name = String(fields.get("name") ?? "").trim();
        const result = signingUp
          ? await authClient.signUp.email({
              email,
              password,
              name: name || email,
            })
          : await authClient.signIn.email({ email, password });
        if (result.error) {
          if (signingUp) showIssue(registrationFailure(result.error, "reader"));
          else
            setError(
              "Couldn't sign in. Check your email and password, or try your passkey.",
            );
          return;
        }
        if (
          result.data &&
          "twoFactorRedirect" in result.data &&
          result.data.twoFactorRedirect
        )
          setFactor(true);
        else setJoining(false);
      }
    } catch {
      setError(
        signingUp
          ? "Couldn't reach the registration service. Check your connection and try again."
          : "Couldn't reach the sign-in service. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  if (setup)
    return (
      <OwnerRegistration
        token={setup}
        onSignIn={() => {
          setSetup("");
          setPasswordForm(true);
        }}
        onCreated={() => setSetup("")}
      />
    );
  if (availability === undefined)
    return (
      <main id="main-content" tabIndex={-1} className="auth-screen">
        <p role="status">Checking this reader…</p>
      </main>
    );
  if (!availability.claimed) return <UnclaimedReader />;
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="auth-screen bg-[var(--reader-bg)] text-[var(--reader-fg)]"
    >
      <div className="w-full max-w-sm">
        <p className="font-serif text-2xl mb-10">Lyrid</p>
        <LockKeyhole size={24} className="mb-4 text-[var(--reader-muted)]" />
        <h1 className="font-serif text-3xl mb-3">
          {signingUp
            ? "Create your account"
            : factor
              ? "One more check"
              : "Your reading desk"}
        </h1>
        <p className="text-sm text-[var(--reader-muted)] mb-7">
          {signingUp
            ? "Save your password in a password manager, because Lyrid can't reset it by email. You can add a passkey after you sign in."
            : factor
              ? "Enter your authenticator code, or use a saved recovery code."
              : "Sign in to return to your articles and notes."}
        </p>
        {!signingUp && !passwordForm && !factor && (
          <button
            ref={passkeyRef}
            disabled={busy}
            className="app-button w-full mb-4"
            onClick={async () => {
              setBusy(true);
              setError("");
              try {
                const result = await authClient.signIn.passkey();
                if (result.error)
                  setError(
                    "Passkey sign-in didn't complete. Try again or use your password.",
                  );
              } catch {
                setError(
                  "Passkeys aren't available here. Use your password instead.",
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            <Fingerprint size={20} />
            {busy ? "Signing in…" : "Continue with a passkey"}
          </button>
        )}
        {(signingUp || passwordForm || factor) && (
          <form
            ref={formRef}
            onSubmit={submit}
            aria-busy={busy}
            className="space-y-4"
          >
            {factor ? (
              <label className="block text-sm">
                {backup ? "Recovery code" : "Authenticator code"}
                <input
                  className="app-input mt-2"
                  name="code"
                  autoComplete="one-time-code"
                  inputMode={backup ? "text" : "numeric"}
                  spellCheck={false}
                  autoCapitalize="none"
                  aria-invalid={Boolean(error) || undefined}
                  aria-describedby={error ? codeErrorId : undefined}
                  onInput={() => {
                    if (error) setError("");
                  }}
                  required
                />
              </label>
            ) : (
              <>
                {signingUp && (
                  <label className="block text-sm">
                    Your name
                    <input
                      className="app-input mt-2"
                      name="name"
                      autoComplete="name"
                      maxLength={100}
                      required
                    />
                  </label>
                )}
                <label className="block text-sm">
                  Email
                  <input
                    className="app-input mt-2"
                    name="email"
                    type="email"
                    autoComplete={signingUp ? "username" : "username webauthn"}
                    aria-invalid={
                      errorField === "email" ||
                      (!signingUp && !factor && Boolean(error))
                        ? true
                        : undefined
                    }
                    aria-describedby={
                      errorField === "email"
                        ? emailErrorId
                        : !signingUp && !factor && error
                          ? formErrorId
                          : undefined
                    }
                    onInput={() => {
                      if (errorField === "email" || (!signingUp && error)) {
                        setError("");
                        setErrorField(null);
                      }
                    }}
                    required
                  />
                </label>
                {errorField === "email" && (
                  <p id={emailErrorId} role="alert" className="text-sm">
                    {error}
                  </p>
                )}
                <AuthPasswordField
                  signingUp={signingUp}
                  error={errorField === "password" ? error : ""}
                  onInput={() => {
                    if (errorField === "password") {
                      setError("");
                      setErrorField(null);
                    }
                  }}
                />
              </>
            )}
            <button className="app-button w-full" disabled={busy}>
              {busy
                ? "Please wait…"
                : signingUp
                  ? "Create my account"
                  : factor
                    ? "Verify and sign in"
                    : "Sign in"}
            </button>
          </form>
        )}
        {!signingUp && (
          <button
            disabled={busy}
            className="min-h-11 w-full text-sm text-[var(--reader-muted)] mt-2"
            onClick={() => {
              if (factor) setBackup(!backup);
              else setPasswordForm(!passwordForm);
              setError("");
            }}
          >
            {factor
              ? backup
                ? "Use an authenticator code"
                : "Use a recovery code"
              : passwordForm
                ? "Use a passkey instead"
                : "Use email and password"}
          </button>
        )}
        {signUpsOpen && !factor && (
          <button
            type="button"
            disabled={busy}
            className={
              signingUp
                ? "min-h-11 w-full text-sm text-[var(--reader-muted)] mt-2"
                : "app-button secondary w-full mt-2"
            }
            onClick={() => {
              setJoining(!signingUp);
              setPasswordForm(false);
              setError("");
              setErrorField(null);
            }}
          >
            {signingUp ? "Back to sign in" : "Create an account"}
          </button>
        )}
        {!signingUp && !factor && <ReaderServer disabled={busy} />}
        {error && !errorField && (
          <p
            id={factor ? codeErrorId : formErrorId}
            role="alert"
            className="mt-4 text-sm text-[var(--reader-fg)]"
          >
            {error}
          </p>
        )}
      </div>
      <SelfHostChoice signUpsOpen={signUpsOpen} className="mt-10" />
      <LegalFooter />
    </main>
  );
}
