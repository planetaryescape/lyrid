"use client";
import dynamic from "next/dynamic";
import { type ReactNode, useId, useState } from "react";
import { toast } from "sonner";
import { InlineError } from "@/components/in-place";
import { ConfirmAction } from "@/components/settings-confirm";
import {
  fieldControl,
  primaryControl,
  quietControl,
  settingsRow,
} from "@/components/settings-controls";
import { SettingsSection } from "@/components/settings-section";
import { authClient } from "@/lib/auth-client";

const QRCode = dynamic(() => import("react-qr-code"), { ssr: false });
const MIN_PASSWORD = 12;

function useTask() {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{
    text: string;
    task: () => Promise<void>;
  } | null>(null);
  async function run(task: () => Promise<void>) {
    setBusy(true);
    setFailure(null);
    try {
      await task();
    } catch (e) {
      setFailure({
        text:
          e instanceof Error
            ? e.message
            : "Couldn't complete that action. Try again.",
        task,
      });
    } finally {
      setBusy(false);
    }
  }
  return {
    busy,
    run,
    clear: () => setFailure(null),
    failed: failure && (
      <InlineError
        message={failure.text}
        busy={busy}
        onRetry={() => void run(failure.task)}
      />
    ),
  };
}

function Method({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description: string;
  action: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="space-y-4 border-b border-[var(--reader-border)] py-5 first:pt-0 last:border-b-0 last:pb-0">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-64">
          <h3 className="text-sm font-medium">{title}</h3>
          <p className="mt-1 text-sm text-[var(--reader-muted)]">
            {description}
          </p>
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

function PasswordField({
  label,
  value,
  onChange,
  isNew = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  isNew?: boolean;
}) {
  const hint = useId();
  return (
    <div>
      <label className="block text-sm">
        {label}
        <input
          type="password"
          autoComplete={isNew ? "new-password" : "current-password"}
          minLength={isNew ? MIN_PASSWORD : undefined}
          aria-describedby={isNew ? hint : undefined}
          className={`${fieldControl} mt-2 block max-w-sm`}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
      {isNew && (
        <p id={hint} className="mt-2 text-xs text-[var(--reader-muted)]">
          Use at least {MIN_PASSWORD} characters.
        </p>
      )}
    </div>
  );
}

function Passkeys() {
  const { data: passkeys, refetch } = authClient.useListPasskeys();
  const { busy, run, failed } = useTask();
  const [confirming, setConfirming] = useState<string | null>(null);
  return (
    <Method
      title="Passkeys"
      description="The everyday way in. Use Face ID, Touch ID, a security key or your password manager. You stay signed in between visits."
      action={
        <button
          type="button"
          className={primaryControl}
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const result = await authClient.passkey.addPasskey({
                name: "My reader passkey",
              });
              if (result.error)
                throw new Error(
                  result.error.message ?? "Passkey setup didn't complete.",
                );
              await refetch();
              toast.success(
                "Passkey added. Next time, choose Continue with a passkey.",
              );
            })
          }
        >
          Add a passkey
        </button>
      }
    >
      {passkeys && passkeys.length > 0 && (
        <div>
          {passkeys.map((key) => (
            <div key={key.id} className={settingsRow}>
              <span className="text-sm">{key.name || "Reader passkey"}</span>
              <ConfirmAction
                label="Remove"
                ariaLabel={`Remove passkey ${key.name || "Reader passkey"}`}
                question="Remove this passkey? You can still use your password."
                confirmLabel="Remove"
                busy={busy}
                open={confirming === key.id}
                onOpenChange={(open) => setConfirming(open ? key.id : null)}
                onConfirm={() =>
                  void run(async () => {
                    const result = await authClient.passkey.deletePasskey({
                      id: key.id,
                    });
                    if (result.error)
                      throw new Error("Couldn't remove this passkey.");
                    await refetch();
                  })
                }
              />
            </div>
          ))}
        </div>
      )}
      {failed}
    </Method>
  );
}

function Password() {
  const { busy, run, clear, failed } = useTask();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const formId = useId();
  const close = () => {
    setOpen(false);
    setCurrent("");
    setNext("");
  };
  return (
    <Method
      title="Password"
      description="A fallback for when you can't use a passkey."
      action={
        <button
          type="button"
          className={quietControl}
          aria-expanded={open}
          aria-controls={formId}
          disabled={busy}
          onClick={() => {
            clear();
            if (open) close();
            else setOpen(true);
          }}
        >
          {open ? "Cancel" : "Change password"}
        </button>
      }
    >
      {open && (
        <form
          id={formId}
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (busy || !current || next.length < MIN_PASSWORD) return;
            void run(async () => {
              const result = await authClient.changePassword({
                currentPassword: current,
                newPassword: next,
                revokeOtherSessions: true,
              });
              if (result.error)
                throw new Error(
                  "Couldn't change your password. Check your current password.",
                );
              close();
              toast.success(
                "Password changed. Other sessions have been signed out.",
              );
            });
          }}
        >
          <PasswordField
            label="Current password"
            value={current}
            onChange={setCurrent}
          />
          <PasswordField
            label="New password"
            value={next}
            onChange={setNext}
            isNew
          />
          <button
            type="submit"
            className={primaryControl}
            disabled={busy || !current || next.length < MIN_PASSWORD}
          >
            {busy ? "Saving…" : "Save new password"}
          </button>
        </form>
      )}
      {failed}
    </Method>
  );
}

function AuthenticatorCodes() {
  const { data: session } = authClient.useSession();
  const enabled = Boolean(session?.user.twoFactorEnabled);
  const { busy, run, clear, failed } = useTask();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [totp, setTotp] = useState<{
    totpURI: string;
    backupCodes: string[];
  } | null>(null);
  const [verified, setVerified] = useState(false);
  const [codesSaved, setCodesSaved] = useState(false);
  const formId = useId();
  const close = () => {
    setOpen(false);
    setPassword("");
  };
  return (
    <Method
      title={`Authenticator codes · ${enabled ? "On" : "Off"}`}
      description="Optional extra protection when you sign in with your password. A passkey doesn't need a second code."
      action={
        !totp && (
          <button
            type="button"
            className={quietControl}
            aria-expanded={open}
            aria-controls={formId}
            disabled={busy}
            onClick={() => {
              clear();
              if (open) close();
              else setOpen(true);
            }}
          >
            {open ? "Cancel" : enabled ? "Turn off" : "Set up"}
          </button>
        )
      }
    >
      {open && !totp && (
        <form
          id={formId}
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (busy || !password) return;
            void run(async () => {
              if (enabled) {
                const result = await authClient.twoFactor.disable({ password });
                if (result.error)
                  throw new Error(
                    "Couldn't disable codes. Check your password.",
                  );
                toast.success("Authenticator codes are off.");
              } else {
                const result = await authClient.twoFactor.enable({ password });
                if (result.error || !result.data)
                  throw new Error(
                    "Couldn't start authenticator setup. Check your password.",
                  );
                setTotp(result.data);
                setVerified(false);
                setCodesSaved(false);
              }
              close();
            });
          }}
        >
          <PasswordField
            label="Current password"
            value={password}
            onChange={setPassword}
          />
          <button
            type="submit"
            className={primaryControl}
            disabled={busy || !password}
          >
            {enabled ? "Turn off codes" : "Continue"}
          </button>
        </form>
      )}
      {totp && (
        <div className="space-y-4">
          {/* Scanners need a light quiet zone, so the QR stays white in dark themes */}
          <div className="w-fit rounded-lg bg-[#fff] p-4">
            <QRCode value={totp.totpURI} size={180} />
          </div>
          <p className="text-sm">
            Scan this QR code in your authenticator, then verify a code.
          </p>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (busy || !code || verified || !codesSaved) return;
              void run(async () => {
                const result = await authClient.twoFactor.verifyTotp({
                  code,
                });
                if (result.error)
                  throw new Error(
                    "That code wasn't accepted. Try the next code.",
                  );
                toast.success("Authenticator codes are on.");
                setVerified(true);
              });
            }}
          >
            <label className="block text-sm">
              Authenticator code
              <input
                className={`${fieldControl} mt-2 max-w-sm`}
                inputMode="numeric"
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
            <button
              type="submit"
              className={primaryControl}
              disabled={busy || !code || verified || !codesSaved}
            >
              {verified ? "Authenticator verified" : "Verify authenticator"}
            </button>
            <p className="text-sm font-medium">
              Save these recovery codes in your password manager. Each works
              once.
            </p>
            <pre className="text-sm leading-7 whitespace-pre-wrap select-all">
              {totp.backupCodes.join("\n")}
            </pre>
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={codesSaved}
                onChange={(e) => setCodesSaved(e.target.checked)}
              />
              I've saved my recovery codes
            </label>
            <p className="text-xs text-[var(--reader-muted)]">
              Save the codes before verifying. Verification may refresh your
              session and close this setup panel.
            </p>
            <button
              type="button"
              className={quietControl}
              disabled={!verified}
              onClick={() => {
                setTotp(null);
                setCode("");
                setVerified(false);
                setCodesSaved(false);
              }}
            >
              I've saved my codes
            </button>
          </form>
        </div>
      )}
      {failed}
    </Method>
  );
}

export function SignInSettings() {
  return (
    <SettingsSection title="Signing in">
      <div>
        <Passkeys />
        <Password />
        <AuthenticatorCodes />
      </div>
    </SettingsSection>
  );
}
