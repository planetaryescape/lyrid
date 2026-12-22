"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { InlineError } from "@/components/in-place";
import { confirmControl, fieldControl } from "@/components/settings-controls";
import { SettingsSection } from "@/components/settings-section";
import { notifyAccountDeleted } from "@/lib/ios-reader";
import {
  deleteAccountOfflineData,
  signOutAndClearOffline,
  useOffline,
} from "@/lib/offline/context";

const CONFIRM = "DELETE";

export function DeleteAccount() {
  const deleteMine = useMutation(api.account.deleteMine);
  const { readerId } = useOffline();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const remove = async () => {
    setBusy(true);
    setError("");
    try {
      const deleted = await deleteMine({ confirmation: typed });
      notifyAccountDeleted(deleted);
      await (readerId
        ? deleteAccountOfflineData(readerId)
        : signOutAndClearOffline()
      ).catch(() => {});
    } catch (e) {
      setError(
        e instanceof ConvexError && typeof e.data === "string"
          ? e.data
          : "Couldn't delete your account. Try again.",
      );
      setBusy(false);
    }
  };
  return (
    <SettingsSection
      id="delete-account"
      title="Delete my account"
      className="scroll-mt-20"
      description="This ends access now. We then remove your library, notes, saved keys, connections and sign-in records. In the iOS app, this also removes this account’s downloads on this device, including unsynced changes. Other devices and backups can keep copies. You can’t undo deletion."
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (busy || typed !== CONFIRM) return;
          void remove();
        }}
      >
        <label className="block text-sm">
          Type {CONFIRM} to confirm
          <input
            className={`${fieldControl} mt-2 max-w-sm`}
            autoComplete="off"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        <div>
          <button
            type="submit"
            className={confirmControl}
            disabled={busy || typed !== CONFIRM}
          >
            {busy ? "Deleting…" : "Delete my account"}
          </button>
        </div>
      </form>
      {error && <InlineError message={error} busy={busy} onRetry={remove} />}
    </SettingsSection>
  );
}
