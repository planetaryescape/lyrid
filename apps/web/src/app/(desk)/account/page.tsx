"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { useQuery } from "convex/react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { DeleteAccount } from "@/components/delete-account";
import { ReaderServer } from "@/components/reader-server";
import { quietControl } from "@/components/settings-controls";
import {
  SettingsPage,
  SettingsSection,
  useLinkedSection,
} from "@/components/settings-section";
import { SignInSettings } from "@/components/sign-in-settings";
import { SourceLink } from "@/components/source-link";
import { authClient } from "@/lib/auth-client";
import { signOutAndClearOffline } from "@/lib/offline/context";

const MOVED_SECTIONS = new Set(["#ai-providers", "#voice-providers"]);

export default function AccountPage() {
  const router = useRouter();
  const { data: session } = authClient.useSession();
  const reader = useQuery(api.auth.currentReader, {});
  useLinkedSection("delete-account", reader !== undefined);
  useEffect(() => {
    const { hash } = window.location;
    if (MOVED_SECTIONS.has(hash)) router.replace(`/account/services${hash}`);
  }, [router]);
  return (
    <SettingsPage title="Account">
      <SettingsSection title="Signed in">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <p className="min-w-0 text-sm [overflow-wrap:anywhere]">
              {reader?.email ?? session?.user.email}
              {reader?.isOwner && (
                <span className="text-[var(--reader-muted)]"> · Owner</span>
              )}
            </p>
            <button
              type="button"
              className={quietControl}
              onClick={() => void signOutAndClearOffline()}
            >
              Sign out
            </button>
          </div>
          <ReaderServer />
        </div>
      </SettingsSection>
      <SignInSettings />
      {reader && !reader.isOwner && <DeleteAccount />}
      <SourceLink />
    </SettingsPage>
  );
}
