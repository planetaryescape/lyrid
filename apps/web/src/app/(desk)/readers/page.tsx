"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { OwnerSetupLink } from "@/components/owner-setup-link";
import { ReportedLinks } from "@/components/reported-links";
import { ConfirmAction } from "@/components/settings-confirm";
import { quietControl, settingsRow } from "@/components/settings-controls";
import { SettingsPage, SettingsSection } from "@/components/settings-section";
import { failureSentence } from "@/lib/failure-copy";

function day(timestamp: number) {
  return new Date(timestamp).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export default function ReadersPage() {
  const me = useQuery(api.auth.currentReader, {});
  const isOwner = me?.isOwner === true;
  const readers = useQuery(api.readers.list, isOwner ? {} : "skip");
  const setStatus = useMutation(api.readers.setStatus);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);

  async function run(task: () => Promise<void>, fallback: string) {
    setBusy(true);
    setMessage("");
    try {
      await task();
    } catch (e) {
      setMessage(failureSentence(e, fallback));
    } finally {
      setBusy(false);
    }
  }

  if (me === undefined)
    return <SettingsPage title="Readers">{null}</SettingsPage>;
  if (!isOwner)
    return (
      <SettingsPage title="Readers">
        <p className="text-sm text-[var(--reader-muted)]">
          Only the reader's owner can manage access.
        </p>
      </SettingsPage>
    );

  return (
    <SettingsPage title="Readers">
      {message && (
        <p role="alert" className="mb-8 text-sm text-[var(--danger)]">
          {message}
        </p>
      )}

      <SettingsSection
        title="Readers"
        description={
          readers?.length === 0
            ? "Only you so far. Other people can create an account on the sign-in page, unless you set SIGN_UPS=closed on the backend."
            : "Turn a reader's access off or on. Their library stays theirs."
        }
      >
        <div>
          {readers?.map((reader) => {
            const key = `reader:${reader._id}`;
            return (
              <div key={reader._id} className={settingsRow}>
                <div className="min-w-0 text-sm">
                  <p className="font-medium break-words">
                    {reader.name || reader.email}{" "}
                    {reader.name && (
                      <span className="font-normal text-[var(--reader-muted)]">
                        · {reader.email}
                      </span>
                    )}
                  </p>
                  <p className="mt-1 text-[13px] text-[var(--reader-muted)]">
                    {reader.deleting
                      ? "Deleting their account"
                      : reader.status === "active"
                        ? "Active"
                        : "Disabled"}{" "}
                    · joined {day(reader.createdAt)}
                  </p>
                </div>
                {!reader.deleting &&
                  (reader.status === "active" ? (
                    <ConfirmAction
                      label="Disable"
                      ariaLabel={`Disable ${reader.email}`}
                      question={`Disable ${reader.email}? They're signed out everywhere until you enable them again.`}
                      confirmLabel="Disable"
                      busy={busy}
                      open={confirming === key}
                      onOpenChange={(open) => setConfirming(open ? key : null)}
                      onConfirm={() =>
                        void run(
                          () =>
                            setStatus({
                              readerId: reader._id,
                              status: "disabled",
                            }).then(() => {}),
                          "Couldn't change this reader's access.",
                        )
                      }
                    />
                  ) : (
                    <button
                      type="button"
                      className={quietControl}
                      disabled={busy}
                      onClick={() =>
                        void run(
                          () =>
                            setStatus({
                              readerId: reader._id,
                              status: "active",
                            }).then(() => {}),
                          "Couldn't change this reader's access.",
                        )
                      }
                    >
                      Enable
                    </button>
                  ))}
              </div>
            );
          })}
        </div>
      </SettingsSection>
      <ReportedLinks />
      <OwnerSetupLink />
    </SettingsPage>
  );
}
