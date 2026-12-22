"use client";
import { useState } from "react";
import { BibleSettings } from "@/components/bible-settings";
import {
  ReadingSettings,
  type ReadingSettingsTab,
  SETTINGS_PAGE_TABS,
} from "@/components/reader-settings-panel";
import { SettingsPage, SettingsSection } from "@/components/settings-section";
import { useReaderSettings } from "@/lib/reader-settings";

export default function ReadingSettingsPage() {
  const { settings, update, resetText } = useReaderSettings();
  const [tab, setTab] = useState<ReadingSettingsTab>("look");
  return (
    <SettingsPage title="Reading">
      <SettingsSection
        title="Look, text and answers"
        description="In an article, Aa opens the same controls. It also has Voices, where you choose and try a voice."
      >
        <div className="max-w-md">
          <ReadingSettings
            settings={settings}
            update={update}
            resetText={resetText}
            tabs={SETTINGS_PAGE_TABS}
            tab={tab}
            onTabChange={setTab}
          />
        </div>
      </SettingsSection>
      <BibleSettings />
    </SettingsPage>
  );
}
