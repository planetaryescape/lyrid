import type { Native } from "@effect/ui-native";
import { Redacted } from "effect";
import { DEFAULT_SERVER_ORIGIN } from "../../discovery/ServerOrigin";
import { textSettings } from "../../reader/appearance/ReadingAppearancePanel";
import { aboutLyrid, licences } from "./aboutViews";
import { deletionWord } from "./accountDeletion";
import { chatGptPlanSection } from "./chatGptPlan";
import { DiagnosticsPanel } from "../diagnostics/DiagnosticsPanel";
import { OfflinePanel } from "./OfflinePanel";
import { OwnerSetupPanel } from "./OwnerSetupPanel";
import { ReadersPanel } from "./ReadersPanel";
import { VoiceControls } from "./VoiceControls";
import { group, loading, problem, text } from "../../ui/pieces";
import {
  cell,
  footnote,
  infoCell,
  inputCell,
  menuCell,
  pressCell,
  section,
  switchCell,
} from "./rows";
import { Message } from "./settingsMessage";
import {
  type ModelCatalogue,
  type ModelItem,
  type ModelRole,
  type Page,
  ProviderInfoList,
  providerNames,
  scopeOptions,
  type SettingsModel,
} from "./settingsModel";
import {
  reportAnswerEmail,
  reportPrivacy,
  supportAddress,
  supportEmail,
} from "./readingSupport";

type H = Native.H<typeof Message.Type>;

export const pageTitles: Readonly<Record<Page, string>> = {
  root: "Settings",
  account: "Account",
  reading: "Reading",
  services: "AI services",
  keys: "Reading services",
  voices: "Voices",
  voice: "Account voice",
  deviceVoice: "Device voice",
  device: "This device",
  about: "Help and about",
  readers: "Readers",
  ownerSetup: "Owner setup",
  delete: "Delete my account",
  lyrid: "About Lyrid",
  licences: "Open source licenses",
  diagnostics: "Diagnostics",
};

function readerLine(model: SettingsModel): string | undefined {
  const reader = model.snapshot?.reader ?? null;
  if (reader === null) return undefined;
  return reader.isOwner ? `${reader.email} · Owner` : reader.email;
}

function serverTitle(unconnected: boolean, origin: string | null): string {
  if (unconnected) return "Connect your account";
  return origin === null || origin === DEFAULT_SERVER_ORIGIN
    ? "Use your own server"
    : "Change server";
}

function signedOut(h: H, model: SettingsModel) {
  return section(
    h,
    {
      id: "signed-out",
      header: "Account",
      ...(model.signedOutNotice === null
        ? {}
        : { footer: model.signedOutNotice }),
    },
    [
      model.origin !== null && infoCell(h, "Server", model.origin),
      model.status === "offline" &&
        cell(h).children(
          problem(h, "Couldn’t reach your server.", {
            onPress: Message.Retry(),
          }),
        ),
      model.status === "signed_out" &&
        pressCell(h, {
          id: "sign-in",
          title: "Sign in",
          onPress: Message.OpenLink({ target: "SignIn" }),
        }),
      pressCell(h, {
        id: "server",
        title: serverTitle(model.status === "no_server", model.origin),
        onPress: Message.OpenLink({ target: "Server" }),
      }),
    ],
  );
}

function trouble(h: H, model: SettingsModel) {
  if (model.status !== "signed_in") return false;
  if (model.problem !== null) {
    return problem(h, model.problem, { onPress: Message.Retry() });
  }
  return model.snapshot === null && loading(h, "Loading preferences…");
}

function thisReader(h: H, model: SettingsModel) {
  const snapshot = model.snapshot;
  if (snapshot?.reader?.isOwner !== true) return false;
  const step = snapshot.ownerSetup;
  const unfinished =
    step !== null && step !== "complete" && step !== "not-owner";
  return section(
    h,
    {
      id: "this-reader",
      header: "This reader",
      footer: unfinished
        ? "Owner setup reviews your sign-in options and first library choices. Your account and reading stay as they are."
        : "See who has an account, and turn access on or off.",
    },
    [
      pressCell(h, {
        id: "readers",
        title: "Readers",
        chevron: true,
        onPress: Message.OpenPage({ page: "readers" }),
      }),
      unfinished &&
        pressCell(h, {
          id: "owner-setup",
          title: "Finish owner setup",
          chevron: true,
          onPress: Message.OpenPage({ page: "ownerSetup" }),
        }),
    ],
  );
}

function root(h: H, model: SettingsModel) {
  const signedIn = model.status === "signed_in";
  const detail = readerLine(model);
  const link = (id: Page, symbolName: string) => ({
    id,
    title: pageTitles[id],
    symbol: symbolName,
    onPress: Message.OpenPage({ page: id }),
  });
  return [
    model.status === null && loading(h, "Opening your settings..."),
    trouble(h, model),
    signedIn &&
      group(h, {
        id: "account",
        rows: [
          {
            ...link("account", "person.crop.circle"),
            ...(detail === undefined ? {} : { detail }),
          },
        ],
      }),
    !signedIn && model.status !== null && signedOut(h, model),
    group(h, {
      id: "pages",
      rows: [
        link("reading", "textformat.size"),
        link("services", "text.bubble"),
        link("voices", "headphones"),
        ...(signedIn
          ? [
              {
                id: "sources",
                title: "Sources",
                symbol: "newspaper",
                onPress: Message.OpenLink({ target: "Sources" }),
              },
            ]
          : []),
        link("device", "iphone"),
      ],
    }),
    signedIn && thisReader(h, model),
    group(h, { id: "help", rows: [link("about", "questionmark.circle")] }),
  ];
}

function account(h: H, model: SettingsModel) {
  if (model.status !== "signed_in") {
    return [model.status !== null && signedOut(h, model)];
  }
  const snapshot = model.snapshot;
  const header = readerLine(model) ?? "Account";
  return [
    trouble(h, model),
    snapshot !== null &&
      section(h, { id: "session", header }, [
        snapshot.origin !== null && infoCell(h, "Server", snapshot.origin),
        snapshot.origin !== null &&
          pressCell(h, {
            id: "signing-in",
            title: "Signing in",
            chevron: true,
            onPress: Message.OpenAddress({
              url: `${snapshot.origin}/account`,
            }),
          }),
        pressCell(h, {
          id: "sign-out",
          title: model.signingOut ? "Signing out..." : "Sign out",
          disabled: model.signingOut,
          onPress: Message.AskSignOut(),
        }),
      ]),
    model.signOutProblem !== null && problem(h, model.signOutProblem),
    snapshot?.reader?.isOwner === false &&
      section(h, { id: "deletion" }, [
        pressCell(h, {
          id: "delete-account",
          title: "Delete my account",
          chevron: true,
          onPress: Message.OpenPage({ page: "delete" }),
        }),
      ]),
  ];
}

function deletion(h: H, model: SettingsModel) {
  return [
    section(
      h,
      {
        id: "delete",
        footer:
          "This signs you out and starts deleting your library, notes, highlights, keys and connected services. Lyrid also removes your account downloads and ChatGPT connection from this device. Articles you saved only on this device stay here. This can’t be undone.",
      },
      [
        inputCell(h, {
          label: `Type ${deletionWord} to confirm`,
          placeholder: `Type ${deletionWord} to confirm`,
          value: model.deleteDraft,
          editable: !model.deleting,
          onInput: (value) => Message.DeleteDraftChanged({ value }),
        }),
        pressCell(h, {
          id: "delete-confirm",
          title: model.deleting ? "Deleting…" : "Delete my account",
          danger: true,
          disabled: model.deleting || model.deleteDraft !== deletionWord,
          onPress: Message.Delete(),
        }),
        model.deleteProblem !== null &&
          cell(h).children(problem(h, model.deleteProblem)),
      ],
    ),
  ];
}

function reading(h: H, model: SettingsModel) {
  const snapshot = model.snapshot;
  const bible = snapshot?.bible ?? null;
  const translations = snapshot?.translations ?? [];
  return [
    trouble(h, model),
    textSettings(h, "settings-reading"),
    bible !== null &&
      section(h, { id: "bible", header: "Bible" }, [
        switchCell(h, {
          label: "Bible reading",
          checked: bible.enabled,
          disabled: model.savingSetting,
          onToggle: (enabled) => Message.ToggleBible({ enabled }),
        }),
        bible.enabled &&
          menuCell(h, {
            id: "bible-scope",
            title: "Look in",
            value:
              scopeOptions.find((option) => option.value === bible.scope)
                ?.label ?? bible.scope,
            disabled: model.savingSetting,
            menu: [
              {
                items: scopeOptions.map((option) => ({
                  id: option.value,
                  title: option.label,
                  checked: bible.scope === option.value,
                })),
              },
            ],
            onSelect: (id) => {
              const option = scopeOptions.find((item) => item.value === id);
              return option && Message.SelectScope({ scope: option.value });
            },
          }),
        bible.enabled &&
          translations.length > 0 &&
          menuCell(h, {
            id: "bible-translation",
            title: "Translation",
            value:
              translations.find((item) => item.code === bible.translation)
                ?.name ?? bible.translation,
            disabled: model.savingSetting,
            menu: [
              {
                items: translations.map((item) => ({
                  id: item.code,
                  title: item.available
                    ? item.name
                    : `${item.name}, not available`,
                  checked: bible.translation === item.code,
                  disabled: !item.available,
                })),
              },
            ],
            onSelect: (id) => Message.SelectTranslation({ translation: id }),
          }),
      ]),
    model.status === "signed_in" &&
      section(
        h,
        {
          id: "reading-time",
          footer:
            "For your goals and stats, share time spent reading and which parts of your articles you read on this device with Lyrid. Your place still syncs when this is off. Turning it off stops future counts.",
        },
        [
          switchCell(h, {
            label: "Count reading time and pages",
            checked: model.countReading,
            onToggle: (enabled) => Message.ToggleCountReading({ enabled }),
          }),
        ],
      ),
  ];
}

function modelLabel(
  catalogue: typeof ModelCatalogue.Type,
  model: typeof ModelItem.Type,
): string {
  const providers = new Set(catalogue.available.map((item) => item.provider));
  if (providers.size <= 1) return model.name;
  const provider = providerNames[model.provider] ?? model.provider;
  return `${model.name} · ${provider}`;
}

export function isCouncilActive(
  catalogue: typeof ModelCatalogue.Type,
): boolean {
  return catalogue.panels.some(
    (panel) => panel.id === catalogue.selected.annotations,
  );
}

function services(h: H, model: SettingsModel) {
  const models = model.snapshot?.models ?? null;
  const panel = models?.panels[0];
  const council = models !== null && isCouncilActive(models);
  const picker = (
    name: string,
    role: typeof ModelRole.Type,
    catalogue: typeof ModelCatalogue.Type,
  ) => {
    const chosen = catalogue.available.find(
      (item) => item.id === catalogue.overrides[role],
    );
    return menuCell(h, {
      id: `model-${role}`,
      title: name,
      value: chosen === undefined ? "Automatic" : modelLabel(catalogue, chosen),
      disabled: model.savingSetting,
      menu: [
        {
          items: [
            { id: "", title: "Automatic", checked: chosen === undefined },
            ...catalogue.available.map((item) => ({
              id: item.id,
              title: modelLabel(catalogue, item),
              checked: chosen?.id === item.id,
            })),
          ],
        },
      ],
      onSelect: (id) =>
        Message.SelectModel({ role, model: id === "" ? null : id }),
    });
  };
  return [
    trouble(h, model),
    models !== null &&
      section(
        h,
        {
          id: "services",
          footer:
            "Connect OpenRouter, OpenAI or Anthropic with your own key, or use your ChatGPT plan, for answers, margin notes, summaries and search.",
        },
        [
          pressCell(h, {
            id: "keys",
            title: "Reading services",
            value: models.available.length === 0 ? "Connect" : "Connected",
            chevron: true,
            onPress: Message.OpenPage({ page: "keys" }),
          }),
        ],
      ),
    chatGptPlanSection(h, model),
    models !== null &&
      models.available.length > 0 &&
      section(h, { id: "models", header: "Account models" }, [
        !council && picker("Annotations", "annotations", models),
        picker("Quick answers", "quick", models),
        picker("Deep study", "deep", models),
      ]),
    models !== null &&
      models.available.length > 0 &&
      panel !== undefined &&
      section(
        h,
        {
          id: "council",
          footer: `${panel.name}. Each one reads the piece, then one of them checks what they found and writes the margin, the summary and the idea map. It costs several times more than one model.`,
        },
        [
          switchCell(h, {
            label: "Council of readers",
            checked: council,
            disabled: model.savingSetting,
            onToggle: (enabled) => Message.ToggleCouncil({ enabled }),
          }),
        ],
      ),
    section(
      h,
      {
        id: "ask-and-define",
        header: "Ask and Define",
        footer:
          "Online answers use your selected ChatGPT plan or the reading services you connect. Reading services may charge for questions and margin suggestions. Suggestions use nearby passages, up to three related notes and excerpts from a finished piece. Choose This device only to keep these requests here.",
      },
      [
        menuCell(h, {
          id: "answer-with",
          title: "Answer with",
          value: model.deviceOnly
            ? "This device only"
            : "Online, then on device",
          menu: [
            {
              items: [
                {
                  id: "online",
                  title: "Online, then on device",
                  checked: !model.deviceOnly,
                },
                {
                  id: "device",
                  title: "This device only",
                  checked: model.deviceOnly,
                },
              ],
            },
          ],
          onSelect: (id) => {
            if (id !== "online" && id !== "device") return undefined;
            return Message.SelectDeviceOnly({ enabled: id === "device" });
          },
        }),
        switchCell(h, {
          label: "Suggest thoughts in the margin",
          checked: model.marginSuggestions,
          onToggle: (enabled) => Message.ToggleMarginSuggestions({ enabled }),
        }),
      ],
    ),
    section(
      h,
      {
        id: "local-answers",
        header: "On this device",
        footer:
          "On-device answer models aren’t available in this build. This device only keeps online answers off.",
      },
      [
        infoCell(h, "Built-in answers", "Unavailable"),
        infoCell(h, "Downloaded answers", "Unavailable"),
      ],
    ),
  ];
}

function providerState(blocked: boolean, paused: boolean): string {
  if (blocked) return "Unavailable";
  return paused ? "Paused" : "Connected";
}

function keys(h: H, model: SettingsModel) {
  const snapshot = model.snapshot;
  if (snapshot === null) return [trouble(h, model)];
  const providers = ProviderInfoList.filter(
    (provider) =>
      !snapshot.unavailableProviders.includes(provider.id) ||
      snapshot.credentials.some((item) => item.provider === provider.id),
  );
  const busy = model.providerBusy !== null;
  return [
    providers.length === 0 &&
      text(
        h,
        "This account can’t connect additional services. You can still use device voices and search for exact words.",
      ),
    ...providers.map((provider) => {
      const saved = snapshot.credentials.find(
        (item) => item.provider === provider.id,
      );
      const blocked = snapshot.unavailableProviders.includes(provider.id);
      const paused = saved?.needsPermission === true;
      const checking = model.providerBusy === provider.id;
      const draft = Redacted.value(model.providerDrafts[provider.id]);
      const failure =
        model.providerProblem?.provider === provider.id
          ? model.providerProblem.message
          : null;
      return section(
        h,
        {
          id: `provider-${provider.id}`,
          header: provider.name,
          footer: provider.hint,
        },
        [
          saved !== undefined &&
            infoCell(
              h,
              providerState(blocked, paused),
              `Key ending ${saved.last4}`,
            ),
          saved !== undefined &&
            paused &&
            !blocked &&
            pressCell(h, {
              id: `review-${provider.id}`,
              title: checking ? "Connecting..." : "Review access",
              disabled: busy,
              onPress: Message.AskConnectProvider({ provider: provider.id }),
            }),
          saved !== undefined &&
            pressCell(h, {
              id: `remove-${provider.id}`,
              title: "Remove key",
              danger: true,
              disabled: busy,
              onPress: Message.AskRemoveProvider({ provider: provider.id }),
            }),
          saved === undefined &&
            !blocked &&
            inputCell(h, {
              label: `${provider.name} API key`,
              placeholder: `${provider.name} API key`,
              value: draft,
              secure: true,
              editable: !busy,
              onInput: (value) =>
                Message.ProviderDraftChanged({
                  provider: provider.id,
                  value: Redacted.make(value),
                }),
            }),
          saved === undefined &&
            !blocked &&
            pressCell(h, {
              id: `connect-${provider.id}`,
              title: checking ? "Checking…" : "Connect…",
              disabled: busy || draft.trim().length === 0,
              onPress: Message.AskConnectProvider({ provider: provider.id }),
            }),
          failure !== null && cell(h).children(problem(h, failure)),
        ],
      );
    }),
    ProviderInfoList.some(
      (provider) => !snapshot.unavailableProviders.includes(provider.id),
    ) &&
      footnote(
        h,
        "Lyrid encrypts your keys in your account. You can remove them here at any time.",
      ),
  ];
}

function voices(h: H, model: SettingsModel) {
  const catalogue = model.snapshot?.voices ?? null;
  const current = catalogue?.voices.find(
    (voice) => voice.id === catalogue.selected,
  );
  const voiceName = () => {
    if (catalogue === null) return null;
    return current === undefined || !current.available
      ? "Choose"
      : current.name;
  };
  return [
    trouble(h, model),
    VoiceControls(h, {
      key: "device-voice",
      props: {
        choosing: false,
        account: voiceName(),
      },
      onEmit: (event) =>
        Message.OpenPage({
          page: event._tag === "DeviceVoices" ? "deviceVoice" : "voice",
        }),
    }),
  ];
}

function deviceVoice(h: H) {
  return [
    VoiceControls(h, {
      key: "device-voice-choice",
      props: { choosing: true, account: null },
    }),
  ];
}

function voice(h: H, model: SettingsModel) {
  const catalogue = model.snapshot?.voices ?? null;
  if (catalogue === null) return [trouble(h, model)];
  const keyless = !catalogue.voices.some((item) => item.available);
  const toKeys = pressCell(h, {
    id: "keys",
    title: "Reading services",
    chevron: true,
    onPress: Message.OpenPage({ page: "keys" }),
  });
  return [
    catalogue.voices.length === 0
      ? text(h, "No account voices are available right now.")
      : section(
          h,
          { id: "voices" },
          catalogue.voices.map((item) => {
            const chosen = catalogue.selected === item.id && item.available;
            return pressCell(h, {
              id: `voice-${item.id}`,
              title: item.name,
              detail: [
                providerNames[item.provider] ?? item.provider,
                item.character,
                item.available ? null : "Not connected",
              ]
                .filter((part) => part !== null)
                .join(" · "),
              symbol: chosen ? "checkmark.circle.fill" : "circle",
              selected: chosen,
              disabled: model.savingSetting || !item.available,
              onPress: Message.SelectVoice({ voice: item.id }),
            });
          }),
        ),
    keyless &&
      section(
        h,
        {
          id: "keyless",
          footer:
            "Device voices work offline. Account voices need a connected service.",
        },
        [toKeys],
      ),
  ];
}

function device(h: H, model: SettingsModel) {
  const quiet = !model.haptics && !model.sound;
  return [
    OfflinePanel(h, {
      key: `offline-${model.account ?? ""}`,
      props: { signedIn: model.status === "signed_in" },
    }),
    section(
      h,
      {
        id: "feedback",
        header: "Touch feedback",
        footer:
          "A brief response to your main actions, on this device only. There is none while Reduce Motion is on.",
      },
      [
        switchCell(h, {
          label: "Haptics",
          checked: model.haptics,
          onToggle: (enabled) => Message.ToggleHaptics({ enabled }),
        }),
        switchCell(h, {
          label: "Soft tap sounds",
          checked: model.sound,
          onToggle: (enabled) => Message.ToggleSound({ enabled }),
        }),
        pressCell(h, {
          id: "test-feedback",
          title: "Test feedback",
          disabled: quiet,
          onPress: Message.TestFeedback(),
        }),
      ],
    ),
    !quiet &&
      model.feedbackTested &&
      footnote(
        h,
        model.reduceMotion
          ? "Touch feedback stays off while Reduce Motion is enabled."
          : "If you didn’t feel a tap, check Sounds and Haptics in your device settings, or try soft tap sounds.",
      ),
  ];
}

function about(h: H, model: SettingsModel) {
  const origin = model.origin ?? DEFAULT_SERVER_ORIGIN;
  const open = (id: string, name: string, url: string) =>
    pressCell(h, {
      id,
      title: name,
      onPress: Message.OpenAddress({ url }),
    });
  return [
    section(h, { id: "support", footer: reportPrivacy }, [
      open("support", supportAddress, supportEmail),
      pressCell(h, {
        id: "copy-support",
        title: "Copy email address",
        symbol: "doc.on.doc",
        onPress: Message.CopySupportAddress(),
      }),
      open("report-answer", "Report an answer", reportAnswerEmail),
      pressCell(h, {
        id: "lyrid",
        title: "About Lyrid",
        chevron: true,
        onPress: Message.OpenPage({ page: "lyrid" }),
      }),
    ]),
    section(h, { id: "legal" }, [
      open("privacy", "Privacy policy", `${origin}/privacy`),
      open("terms", "Terms of service", `${origin}/terms`),
      pressCell(h, {
        id: "licences",
        title: "Open source licenses",
        chevron: true,
        onPress: Message.OpenPage({ page: "licences" }),
      }),
      pressCell(h, {
        id: "diagnostics",
        title: "Diagnostics",
        chevron: true,
        onPress: Message.OpenPage({ page: "diagnostics" }),
      }),
      pressCell(h, {
        id: "build",
        title: "Build",
        chevron: true,
        onPress: Message.OpenLink({ target: "Build" }),
      }),
    ]),
  ];
}

export const pages = {
  root,
  account,
  reading,
  services,
  keys,
  voices,
  voice,
  deviceVoice,
  device,
  about,
  readers: (h: H, model: SettingsModel) => [
    model.status === "signed_in" &&
      ReadersPanel(h, { key: `readers-${model.account ?? ""}`, props: {} }),
  ],
  ownerSetup: (h: H, model: SettingsModel) => [
    model.status === "signed_in" &&
      model.origin !== null &&
      OwnerSetupPanel(h, {
        key: `owner-${model.account ?? ""}`,
        props: { origin: model.origin },
      }),
  ],
  delete: deletion,
  lyrid: (h: H, model: SettingsModel) => aboutLyrid(h, model.today),
  licences,
  diagnostics: (h: H) => [
    DiagnosticsPanel(h, { key: "diagnostics", props: {} }),
  ],
};
