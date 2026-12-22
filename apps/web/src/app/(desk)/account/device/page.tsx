import { FeedbackPreferences } from "@/components/interaction-feedback";
import { OfflineLibrarySettings } from "@/components/offline-library-settings";
import { SettingsPage } from "@/components/settings-section";

export default function DevicePage() {
  return (
    <SettingsPage title="This device">
      <OfflineLibrarySettings />
      <FeedbackPreferences />
    </SettingsPage>
  );
}
