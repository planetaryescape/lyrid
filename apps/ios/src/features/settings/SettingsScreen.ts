import { Native } from "@effect/ui-native";
import {
  AccessibilityInfo,
  Alert,
  Linking,
  Vibration,
} from "@effect/ui-native/kit";
import { Layer, Redacted, Result, Schema } from "effect";
import { Command, Component, Router } from "effect/ui";
import { AccountStatus } from "../../account/AccountApi";
import { watchActiveAccount } from "../../app/AccountSessionHost";
import { AppRoute } from "../../app/Routes";
import { loading, problem, topBar, edgeScreen } from "../../ui/pieces";
import { ThemeName, themeChanges } from "../../ui/theme";
import { DeleteAccount, deletionWord } from "./accountDeletion";
import { showerSentence } from "./aboutViews";
import {
  ConnectChatGpt,
  DisconnectChatGpt,
  RefreshChatGptModels,
  ResumeChatGpt,
} from "./chatGptPlanCommands";
import { formScroll } from "./rows";
import {
  ConnectProvider,
  LoadSettings,
  RemoveProvider,
  SaveAskPreference,
  SaveCountReading,
  SaveSetting,
  SignOut,
  Start,
} from "./settingsCommands";
import { Message } from "./settingsMessage";
import {
  ChatGptActivity,
  type LinkTarget,
  Page,
  ProviderId,
  ProviderInfoList,
  RetryableSetting,
  SettingsSnapshot,
} from "./settingsModel";
import { pages, pageTitles } from "./settingsPages";
import { CopySupportAddress } from "./readingSupport";

function routeFor(target: typeof LinkTarget.Type) {
  switch (target) {
    case "Sources":
      return AppRoute.Sources();
    case "Downloads":
      return AppRoute.Downloads();
    case "Server":
      return AppRoute.Server();
    case "SignIn":
      return AppRoute.SignIn();
    case "Build":
      return AppRoute.Build();
  }
}

const pageRoot: Page = "root";

const headedPages: ReadonlyArray<Page> = [
  "account",
  "reading",
  "voices",
  "device",
  "diagnostics",
];

const parents: Readonly<Record<Page, Page>> = {
  root: "root",
  account: "root",
  reading: "root",
  services: "root",
  keys: "services",
  voices: "root",
  voice: "voices",
  deviceVoice: "voices",
  device: "root",
  about: "root",
  readers: "root",
  ownerSetup: "root",
  delete: "account",
  lyrid: "about",
  licences: "about",
  diagnostics: "about",
};

function ask(options: {
  readonly title: string;
  readonly message?: string;
  readonly confirm: string;
  readonly destructive?: boolean;
}) {
  return Alert.Alert.make({
    title: options.title,
    ...(options.message === undefined ? {} : { message: options.message }),
    buttons: [
      { id: "cancel", text: "Cancel", style: "cancel" },
      {
        id: "confirm",
        text: options.confirm,
        style: options.destructive === true ? "destructive" : "default",
      },
    ],
  });
}

const confirmed = (pressed: Result.Result<string | undefined, unknown>) =>
  Result.getOrUndefined(pressed) === "confirm";

const emptyDrafts = {
  openrouter: Redacted.make(""),
  openai: Redacted.make(""),
  anthropic: Redacted.make(""),
};

const emptyAccount = {
  snapshot: null,
  problem: null,
  signingOut: false,
  signOutProblem: null,
  savingSetting: false,
  settingProblem: null,
  lastSettingChange: null,
  previousSingleReader: null,
  providerDrafts: emptyDrafts,
  providerBusy: null,
  providerProblem: null,
  chatgptBusy: null,
  chatgptProblem: null,
  chatgptNotice: null,
  countReading: false,
  deleteDraft: "",
  deleting: false,
  deleteProblem: null,
};

const SettingsView = Native.component({
  name: "SettingsView",
  props: Schema.Struct({
    canGoBack: Schema.Boolean,
    active: Schema.Boolean,
  }),
  model: Schema.Struct({
    status: Schema.NullOr(AccountStatus),
    page: Page,
    theme: Schema.NullOr(ThemeName),
    origin: Schema.NullOr(Schema.String),
    account: Schema.NullOr(Schema.String),
    binding: Schema.NullOr(Schema.Finite),
    loading: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    snapshot: Schema.NullOr(SettingsSnapshot),
    signingOut: Schema.Boolean,
    signOutProblem: Schema.NullOr(Schema.String),
    signedOutNotice: Schema.NullOr(Schema.String),
    savingSetting: Schema.Boolean,
    settingProblem: Schema.NullOr(Schema.String),
    lastSettingChange: Schema.NullOr(RetryableSetting),
    previousSingleReader: Schema.NullOr(Schema.String),
    providerDrafts: Schema.Struct({
      openrouter: Schema.Redacted(Schema.String),
      openai: Schema.Redacted(Schema.String),
      anthropic: Schema.Redacted(Schema.String),
    }),
    providerBusy: Schema.NullOr(ProviderId),
    providerProblem: Schema.NullOr(
      Schema.Struct({ provider: ProviderId, message: Schema.String }),
    ),
    chatgptBusy: Schema.NullOr(ChatGptActivity),
    chatgptProblem: Schema.NullOr(Schema.String),
    chatgptNotice: Schema.NullOr(Schema.String),
    haptics: Schema.Boolean,
    sound: Schema.Boolean,
    feedbackTested: Schema.Boolean,
    reduceMotion: Schema.Boolean,
    deviceOnly: Schema.Boolean,
    marginSuggestions: Schema.Boolean,
    countReading: Schema.Boolean,
    deleteDraft: Schema.String,
    deleting: Schema.Boolean,
    deleteProblem: Schema.NullOr(Schema.String),
    today: Schema.String,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      status: null,
      page: "root",
      theme: null,
      origin: null,
      account: null,
      binding: null,
      loading: false,
      signedOutNotice: null,
      ...emptyAccount,
      haptics: true,
      sound: false,
      feedbackTested: false,
      reduceMotion: false,
      deviceOnly: false,
      marginSuggestions: true,
      today: showerSentence(new Date()),
    }).run(Start.make({})),
  onPropsChange: (props, previous) =>
    props.active && !previous.active ? Message.Recheck() : undefined,
  subscriptions: () => [
    watchActiveAccount("settings-account", (account) =>
      Message.BindingChanged({ binding: account?.id ?? null }),
    ),
    themeChanges((name) => Message.Themed({ name })),
    AccessibilityInfo.onChange("reduceMotion", (enabled) =>
      Message.ReduceMotionChanged({ enabled }),
    ),
  ],
  update: {
    Back: ($) => {
      if ($.model.page === "root") {
        return $.run(Router.Back.make().pipe(Command.asNoop));
      }
      const next = $.evolve({
        page: parents[$.model.page],
        providerDrafts: emptyDrafts,
        providerProblem: null,
        chatgptProblem: null,
        chatgptNotice: null,
        deleteDraft: "",
        deleteProblem: null,
      });
      return $.model.page === "ownerSetup"
        ? next.run(LoadSettings.make({}))
        : next;
    },
    OpenPage: ($, { page }) => $.evolve({ page }),
    OpenLink: ($, { target }) =>
      $.run(Router.push(AppRoute, routeFor(target)).pipe(Command.asNoop)),
    OpenAddress: ($, { url }) =>
      $.run(Linking.Open.make({ url }).pipe(Command.asNoop)),
    Themed: ($, { name }) => $.evolve({ theme: name }),
    Started: (
      $,
      { status, account, origin, deviceOnly, marginSuggestions },
    ) => {
      const kept =
        account === $.model.account || status === "offline"
          ? $.model
          : {
              ...$.model,
              ...emptyAccount,
              account,
              page: pageRoot,
            };
      return status === "signed_in"
        ? $.set({
            ...kept,
            status,
            origin,
            deviceOnly,
            marginSuggestions,
            loading: true,
            signedOutNotice: null,
          }).run(LoadSettings.make({}))
        : $.set({
            ...kept,
            status,
            origin: origin ?? kept.origin,
            deviceOnly,
            marginSuggestions,
            loading: false,
            snapshot: null,
          });
    },
    BindingChanged: ($, { binding }) => {
      if (binding === $.model.binding) return $;
      const next = $.evolve({ binding });
      return $.model.status === null
        ? next
        : next.evolve({ status: null, snapshot: null }).run(Start.make({}));
    },
    Recheck: ($) => $.evolve({ signingOut: false }).run(Start.make({})),
    Loaded: ($, { snapshot }) =>
      snapshot.account === $.model.account
        ? $.evolve({
            loading: false,
            problem: null,
            snapshot,
            countReading: snapshot.countReading,
          })
        : $.evolve({ status: null, snapshot: null }).run(Start.make({})),
    LoadFailed: ($, { message }) =>
      $.evolve({
        loading: false,
        problem: message,
      }),
    Retry: ($) =>
      $.evolve({ problem: null, loading: true, snapshot: null }).run(
        Start.make({}),
      ),
    AskSignOut: ($) => {
      if ($.model.signingOut) return $;
      const account = $.model.account;
      return $.evolve({ signOutProblem: null }).run(
        ask({
          title: "Sign out of Lyrid on this device?",
          message:
            "Your account downloads stay here, locked, until you sign in again.",
          confirm: "Sign out",
          destructive: true,
        }).pipe(
          Command.map((pressed) =>
            Message.SignOutAnswered({
              account,
              confirmed: confirmed(pressed),
            }),
          ),
        ),
      );
    },
    SignOutAnswered: ($, answer) =>
      !answer.confirmed || $.model.signingOut
        ? $
        : $.evolve({ signingOut: true, signOutProblem: null }).run(
            SignOut.make({ account: answer.account }),
          ),
    SignedOut: ($) =>
      $.evolve({
        ...emptyAccount,
        page: "root",
        status: "signed_out",
        account: null,
        loading: false,
        signedOutNotice:
          "You are signed out. Your account downloads stay locked on this device until you sign in again.",
      }),
    SignOutFailed: ($, { message }) =>
      $.evolve({
        signingOut: false,
        signOutProblem: message,
      }),
    ToggleBible: ($, { enabled }) => {
      if ($.model.savingSetting) return $;
      if (!enabled) {
        const account = $.model.account;
        return $.run(
          ask({
            title: "Turn off Bible reading and stop pending studies?",
            confirm: "Turn off Bible reading",
            destructive: true,
          }).pipe(
            Command.map((pressed) =>
              Message.DisableBibleAnswered({
                account,
                confirmed: confirmed(pressed),
              }),
            ),
          ),
        );
      }
      const change = RetryableSetting.BibleEnabled({ enabled: true });
      return $.evolve({
        savingSetting: true,
        settingProblem: null,
        lastSettingChange: change,
      }).run(SaveSetting.make({ change }));
    },
    DisableBibleAnswered: ($, answer) => {
      if (
        !answer.confirmed ||
        answer.account !== $.model.account ||
        $.model.savingSetting
      ) {
        return $;
      }
      const change = RetryableSetting.BibleEnabled({ enabled: false });
      return $.evolve({
        savingSetting: true,
        settingProblem: null,
        lastSettingChange: change,
      }).run(SaveSetting.make({ change }));
    },
    SelectScope: ($, { scope }) => {
      if ($.model.savingSetting) return $;
      const change = RetryableSetting.BibleScope({ scope });
      return $.evolve({
        savingSetting: true,
        settingProblem: null,
        lastSettingChange: change,
      }).run(SaveSetting.make({ change }));
    },
    SelectTranslation: ($, { translation }) => {
      if ($.model.savingSetting) return $;
      const change = RetryableSetting.BibleTranslation({ translation });
      return $.evolve({
        savingSetting: true,
        settingProblem: null,
        lastSettingChange: change,
      }).run(SaveSetting.make({ change }));
    },
    SelectModel: ($, { role, model }) => {
      if ($.model.savingSetting) return $;
      const change = RetryableSetting.Model({ role, model });
      return $.evolve({
        savingSetting: true,
        settingProblem: null,
        lastSettingChange: change,
      }).run(SaveSetting.make({ change }));
    },
    ToggleCouncil: ($, { enabled }) => {
      const models = $.model.snapshot?.models;
      if ($.model.savingSetting || !models) return $;
      const panel = models.panels[0];
      if (!panel) return $;
      const remembered = enabled
        ? (models.overrides.annotations ?? null)
        : $.model.previousSingleReader;
      const fallback =
        remembered !== null &&
        models.available.some((item) => item.id === remembered)
          ? remembered
          : null;
      const change = RetryableSetting.Model({
        role: "annotations",
        model: enabled ? panel.id : fallback,
      });
      return $.evolve({
        previousSingleReader: remembered,
        savingSetting: true,
        settingProblem: null,
        lastSettingChange: change,
      }).run(SaveSetting.make({ change }));
    },
    SelectVoice: ($, { voice }) => {
      if ($.model.savingSetting) return $;
      const change = RetryableSetting.Voice({ voice });
      return $.evolve({
        savingSetting: true,
        settingProblem: null,
        lastSettingChange: change,
      }).run(SaveSetting.make({ change }));
    },
    RetrySetting: ($) => {
      const change = $.model.lastSettingChange;
      if ($.model.savingSetting || change === null) return $;
      return $.evolve({
        savingSetting: true,
        settingProblem: null,
      }).run(SaveSetting.make({ change }));
    },
    SettingSaved: ($, { snapshot }) => {
      if (snapshot.account !== $.model.account) return $;
      return $.evolve({
        savingSetting: false,
        settingProblem: null,
        lastSettingChange: null,
        snapshot,
      });
    },
    SettingFailed: ($, { message }) =>
      $.evolve({
        savingSetting: false,
        settingProblem: message,
      }),
    ProviderDraftChanged: ($, { provider, value }) =>
      $.evolve({
        providerDrafts: { ...$.model.providerDrafts, [provider]: value },
        providerProblem:
          $.model.providerProblem?.provider === provider
            ? null
            : $.model.providerProblem,
      }),
    AskConnectProvider: ($, { provider }) => {
      if ($.model.providerBusy !== null) return $;
      const saved = $.model.snapshot?.credentials.find(
        (item) => item.provider === provider,
      );
      const draft = Redacted.value($.model.providerDrafts[provider]).trim();
      const info = ProviderInfoList.find((item) => item.id === provider);
      if ((!saved && draft.length === 0) || info === undefined) return $;
      const account = $.model.account;
      return $.evolve({ providerProblem: null }).run(
        ask({
          title: `Allow ${info.name} to use reading data?`,
          message: info.disclosure,
          confirm: "Allow and connect",
        }).pipe(
          Command.map((pressed) =>
            Message.ConnectProviderAnswered({
              provider,
              account,
              confirmed: confirmed(pressed),
            }),
          ),
        ),
      );
    },
    ConnectProviderAnswered: ($, answer) => {
      const { provider } = answer;
      if (
        !answer.confirmed ||
        answer.account !== $.model.account ||
        $.model.providerBusy !== null
      ) {
        return $;
      }
      const saved = $.model.snapshot?.credentials.find(
        (item) => item.provider === provider,
      );
      const draft = Redacted.value($.model.providerDrafts[provider]).trim();
      if (saved && saved.needsPermission === true) {
        return $.evolve({
          providerBusy: provider,
          providerProblem: null,
        }).run(
          ConnectProvider.make({
            provider,
            apiKey: null,
            updatedAt: saved.updatedAt,
            allowProcessing: true,
          }),
        );
      }
      if (draft.length === 0) return $;
      return $.evolve({ providerBusy: provider, providerProblem: null }).run(
        ConnectProvider.make({
          provider,
          apiKey: Redacted.make(draft),
          updatedAt: null,
          allowProcessing: true,
        }),
      );
    },
    ProviderSaved: ($, { provider, snapshot }) => {
      if (snapshot.account !== $.model.account) return $;
      return $.evolve({
        providerBusy: null,
        providerProblem: null,
        providerDrafts: {
          ...$.model.providerDrafts,
          [provider]: Redacted.make(""),
        },
        snapshot,
      });
    },
    ProviderFailed: ($, { provider, message }) =>
      $.evolve({
        providerBusy: null,
        providerProblem: { provider, message },
      }),
    AskRemoveProvider: ($, { provider }) => {
      const info = ProviderInfoList.find((item) => item.id === provider);
      if ($.model.providerBusy !== null || info === undefined) return $;
      const account = $.model.account;
      return $.evolve({ providerProblem: null }).run(
        ask({
          title: `Remove your ${info.name} key?`,
          message: "Features that need it stop until you add a key again.",
          confirm: "Remove",
          destructive: true,
        }).pipe(
          Command.map((pressed) =>
            Message.RemoveProviderAnswered({
              provider,
              account,
              confirmed: confirmed(pressed),
            }),
          ),
        ),
      );
    },
    RemoveProviderAnswered: ($, answer) =>
      !answer.confirmed ||
      answer.account !== $.model.account ||
      $.model.providerBusy !== null
        ? $
        : $.evolve({
            providerBusy: answer.provider,
            providerProblem: null,
          }).run(RemoveProvider.make({ provider: answer.provider })),
    ProviderRemoved: ($, { snapshot }) =>
      snapshot.account === $.model.account
        ? $.evolve({ providerBusy: null, providerProblem: null, snapshot })
        : $,
    AskConnectChatGpt: ($, { consent }) => {
      if ($.model.chatgptBusy !== null) return $;
      const account = $.model.account;
      return $.evolve({ chatgptProblem: null, chatgptNotice: null }).run(
        ask({
          title: consent ? "Allow plan usage?" : "Use your ChatGPT plan?",
          message:
            "Allow OpenAI to process your reading text, questions and relevant notes for answers and automatic annotations using your ChatGPT plan. Eligible requests count toward your ChatGPT plan usage. You can disconnect at any time.",
          confirm: consent ? "Allow plan usage" : "Continue with ChatGPT",
        }).pipe(
          Command.map((pressed) =>
            Message.ConnectChatGptAnswered({
              account,
              consent,
              confirmed: confirmed(pressed),
            }),
          ),
        ),
      );
    },
    ConnectChatGptAnswered: ($, answer) => {
      if (
        !answer.confirmed ||
        answer.account !== $.model.account ||
        $.model.chatgptBusy !== null
      ) {
        return $;
      }
      return $.evolve({
        chatgptBusy: "connect",
        chatgptProblem: null,
        chatgptNotice: null,
      }).run(ConnectChatGpt.make({ consent: answer.consent }));
    },
    ChatGptStarted: ($, { url }) =>
      $.evolve({
        chatgptBusy: null,
        chatgptProblem: null,
      }).run(Linking.Open.make({ url }).pipe(Command.asNoop)),
    AskDisconnectChatGpt: ($) => {
      if ($.model.chatgptBusy !== null) return $;
      const account = $.model.account;
      return $.evolve({ chatgptProblem: null }).run(
        ask({
          title: "Disconnect ChatGPT?",
          message:
            "Features that use your plan stop until you connect again. Your other connected services can answer new questions.",
          confirm: "Disconnect",
          destructive: true,
        }).pipe(
          Command.map((pressed) =>
            Message.DisconnectChatGptAnswered({
              account,
              confirmed: confirmed(pressed),
            }),
          ),
        ),
      );
    },
    DisconnectChatGptAnswered: ($, answer) =>
      !answer.confirmed ||
      answer.account !== $.model.account ||
      $.model.chatgptBusy !== null
        ? $
        : $.evolve({
            chatgptBusy: "disconnect",
            chatgptProblem: null,
            chatgptNotice: null,
          }).run(DisconnectChatGpt.make({})),
    ChatGptDisconnected: ($, { snapshot, revoked }) =>
      snapshot.account !== $.model.account
        ? $
        : $.evolve({
            chatgptBusy: null,
            snapshot,
            chatgptNotice: revoked ? "ChatGPT disconnected." : null,
            chatgptProblem: revoked
              ? null
              : "Disconnected here, but ChatGPT didn’t confirm. Also disconnect this reader in ChatGPT Settings.",
          }),
    ResumeChatGpt: ($) =>
      $.model.chatgptBusy !== null
        ? $
        : $.evolve({
            chatgptBusy: "resume",
            chatgptProblem: null,
            chatgptNotice: null,
          }).run(ResumeChatGpt.make({})),
    RefreshChatGptModels: ($) =>
      $.model.chatgptBusy !== null
        ? $
        : $.evolve({
            chatgptBusy: "models",
            chatgptProblem: null,
            chatgptNotice: null,
          }).run(RefreshChatGptModels.make({})),
    ChatGptUpdated: ($, { snapshot, notice }) =>
      snapshot.account === $.model.account
        ? $.evolve({
            chatgptBusy: null,
            chatgptProblem: null,
            chatgptNotice: notice,
            snapshot,
          })
        : $,
    ChatGptFailed: ($, { message }) =>
      $.evolve({
        chatgptBusy: null,
        chatgptProblem: message,
      }),
    ToggleCountReading: ($, { enabled }) => {
      const account = $.model.account;
      const next = $.evolve({ countReading: enabled });
      return account === null
        ? next
        : next.run(SaveCountReading.make({ account, enabled }));
    },
    CountReadingSaved: ($) => $,
    SelectDeviceOnly: ($, { enabled }) =>
      $.evolve({ deviceOnly: enabled }).run(
        SaveAskPreference.make({ key: "deviceOnly", enabled }),
      ),
    ToggleMarginSuggestions: ($, { enabled }) =>
      $.evolve({ marginSuggestions: enabled }).run(
        SaveAskPreference.make({ key: "marginSuggestions", enabled }),
      ),
    AskPreferenceSaved: ($) => $,
    DeleteDraftChanged: ($, { value }) => $.evolve({ deleteDraft: value }),
    Delete: ($) =>
      $.model.deleting || $.model.deleteDraft !== deletionWord
        ? $
        : $.evolve({ deleting: true, deleteProblem: null }).run(
            DeleteAccount.make({
              account: $.model.account,
              confirmation: $.model.deleteDraft,
            }),
          ),
    Deleted: ($, { removed }) =>
      $.evolve({
        ...emptyAccount,
        page: "account",
        status: "signed_out",
        account: null,
        loading: false,
        signedOutNotice: removed
          ? "Your account is being deleted."
          : "Your account is being deleted. Some data from it remains on this device. Lyrid will try again next time you open the app.",
      }),
    DeleteFailed: ($, { message }) =>
      $.evolve({ deleting: false, deleteProblem: message }),
    ToggleHaptics: ($, { enabled }) =>
      $.evolve({ haptics: enabled, feedbackTested: false }),
    ToggleSound: ($, { enabled }) =>
      $.evolve({ sound: enabled, feedbackTested: false }),
    TestFeedback: ($) => {
      if (!$.model.haptics && !$.model.sound) return $;
      const next = $.evolve({ feedbackTested: true });
      return !$.model.reduceMotion && $.model.haptics
        ? next.run(
            Vibration.Vibrate.make({ duration: 20 }).pipe(Command.asNoop),
          )
        : next;
    },
    ReduceMotionChanged: ($, { enabled }) =>
      $.evolve({ reduceMotion: enabled }),
    CopySupportAddress: ($) =>
      $.run(CopySupportAddress.make().pipe(Command.asNoop)),
  },
  view: (h, model) =>
    edgeScreen(h).children(
      topBar(h, {
        title: pageTitles[model.page],
        ...(h.props.canGoBack || model.page !== "root"
          ? { back: Message.Back() }
          : {}),
      }),
      formScroll(h, headedPages.includes(model.page))
        .key(model.page)
        .children(
          model.settingProblem !== null &&
            problem(
              h,
              model.settingProblem,
              model.lastSettingChange === null
                ? undefined
                : {
                    onPress: Message.RetrySetting(),
                    disabled: model.savingSetting,
                  },
            ),
          ...pages[model.page](h, model),
          model.savingSetting && loading(h, "Saving setting..."),
        ),
    ),
});

export const SettingsScreen = Component.provide(
  SettingsView,
  Layer.mergeAll(
    Start.layer,
    LoadSettings.layer,
    SignOut.layer,
    SaveSetting.layer,
    SaveCountReading.layer,
    SaveAskPreference.layer,
    ConnectProvider.layer,
    RemoveProvider.layer,
    ConnectChatGpt.layer,
    DisconnectChatGpt.layer,
    ResumeChatGpt.layer,
    RefreshChatGptModels.layer,
    DeleteAccount.layer,
  ),
);
