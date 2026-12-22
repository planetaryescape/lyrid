import { AiProviders } from "@/components/ai-providers";
import { SettingsPage } from "@/components/settings-section";
import { VoiceProviders } from "@/components/voice-providers";

export default function ServicesPage() {
  return (
    <SettingsPage title="AI and voices">
      <AiProviders />
      <VoiceProviders />
    </SettingsPage>
  );
}
