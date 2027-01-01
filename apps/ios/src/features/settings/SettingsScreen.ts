import { Native } from "@effect/ui-native";
import { AccessibilityInfo, Vibration } from "@effect/ui-native/kit";
import { Effect, Layer, Redacted, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import {
  AccountApi,
  AccountApiError,
  AccountStatus,
} from "../../account/AccountApi";
import { watchActiveAccount } from "../../app/AccountSessionHost";
import { AppRoute } from "../../app/Routes";
import {
  alert,
  body,
  button,
  caption,
  colors,
  heading,
  inputStyle,
  page,
  row,
  scrollBody,
  section,
} from "../kit";
import {
  card,
  choiceRow,
  confirmBox,
  formatDay,
  toggleRow,
} from "./settingsUi";

const ReadingScope = Schema.Literals(["articles", "mixed", "bible"]);
const ModelRole = Schema.Literals(["annotations", "quick", "deep"]);
const ProviderId = Schema.Literals(["openrouter", "openai", "anthropic"]);
const LinkTarget = Schema.Literals([
  "ReadingRoom",
  "Dictionary",
  "Ideas",
  "Ask",
  "Sources",
  "GuestLibrary",
  "Server",
  "SignIn",
]);

const ReaderIdentity = Schema.Struct({
  isOwner: Schema.Boolean,
  email: Schema.String,
  name: Schema.String,
});

const BiblePreferences = Schema.Struct({
  enabled: Schema.Boolean,
  translation: Schema.String,
  scope: ReadingScope,
});

const BibleTranslation = Schema.Struct({
  code: Schema.String,
  name: Schema.String,
  available: Schema.Boolean,
});

const ModelItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  provider: Schema.String,
});

const ModelCatalogue = Schema.Struct({
  overrides: Schema.Struct({
    annotations: Schema.optionalKey(Schema.NullOr(Schema.String)),
    quick: Schema.optionalKey(Schema.NullOr(Schema.String)),
    deep: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  selected: Schema.Struct({
    annotations: Schema.NullOr(Schema.String),
    quick: Schema.NullOr(Schema.String),
    deep: Schema.NullOr(Schema.String),
  }),
  available: Schema.Array(ModelItem),
  panels: Schema.Array(ModelItem),
});

const VoiceItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  character: Schema.String,
  provider: Schema.String,
  available: Schema.Boolean,
});

const VoiceCatalogue = Schema.Struct({
  selected: Schema.String,
  voices: Schema.Array(VoiceItem),
});

const AppToken = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  last4: Schema.String,
  createdAt: Schema.Finite,
  lastUsedAt: Schema.NullOr(Schema.Finite),
});

const CreatedToken = Schema.Struct({
  id: Schema.String,
  token: Schema.String,
});

const SavedCredential = Schema.Struct({
  provider: ProviderId,
  last4: Schema.String,
  needsPermission: Schema.optionalKey(Schema.Boolean),
  updatedAt: Schema.Finite,
});

const ProviderCapabilities = Schema.Struct({
  unavailable: Schema.optionalKey(Schema.Array(ProviderId)),
});

const SavedKeyReply = Schema.Struct({
  provider: ProviderId,
  last4: Schema.String,
});

function providerStatus(
  connected: boolean,
  blocked: boolean,
  paused: boolean,
): string {
  if (!connected) return "Not connected";
  if (blocked) return "Unavailable";
  return paused ? "Paused" : "Connected";
}

const SettingsSnapshot = Schema.Struct({
  account: Schema.NullOr(Schema.String),
  origin: Schema.NullOr(Schema.String),
  reader: Schema.NullOr(ReaderIdentity),
  bible: BiblePreferences,
  translations: Schema.Array(BibleTranslation),
  models: ModelCatalogue,
  voices: VoiceCatalogue,
  tokens: Schema.Array(AppToken),
  credentials: Schema.Array(SavedCredential),
  unavailableProviders: Schema.Array(ProviderId),
});

const RetryableSetting = UiSchema.TaggedEnum({
  BibleEnabled: { enabled: Schema.Boolean },
  BibleScope: { scope: ReadingScope },
  BibleTranslation: { translation: Schema.String },
  Model: { role: ModelRole, model: Schema.NullOr(Schema.String) },
  Voice: { voice: Schema.String },
});

const PickerKey = Schema.Literals([
  "translation",
  "annotations",
  "quick",
  "deep",
  "voice",
]);

const ProviderInfoList: ReadonlyArray<{
  readonly id: typeof ProviderId.Type;
  readonly name: string;
  readonly hint: string;
  readonly disclosure: string;
}> = [
  {
    id: "openrouter",
    name: "OpenRouter",
    hint: "Reading, search and speech.",
    disclosure:
      "Lyrid stores your key encrypted. OpenRouter can receive articles, books, questions and notes for answers and automatic margin notes. It can also index your library for search. If you choose an account voice, it receives text for speech. OpenRouter forwards requests to the services that run your chosen models. This can use paid credit, even when the app is closed. Remove the key to stop future requests.",
  },
  {
    id: "openai",
    name: "OpenAI",
    hint: "Reading and search.",
    disclosure:
      "Lyrid stores your key encrypted. OpenAI can receive articles, books, questions and notes for answers and automatic margin notes. It can also index your library for search. This can use paid credit, even when the app is closed. Remove the key to stop future requests.",
  },
  {
    id: "anthropic",
    name: "Anthropic",
    hint: "Reading and margin notes.",
    disclosure:
      "Lyrid stores your key encrypted. Anthropic can receive articles, books, questions and notes for answers and automatic margin notes. This can use paid credit, even when the app is closed. Remove the key to stop future requests.",
  },
];

const providerNames: Readonly<Record<string, string>> = {
  openrouter: "OpenRouter",
  openai: "OpenAI",
  anthropic: "Anthropic",
  chatgpt: "ChatGPT plan",
};

const scopeOptions: ReadonlyArray<{
  readonly value: typeof ReadingScope.Type;
  readonly label: string;
}> = [
  { value: "articles", label: "Articles only" },
  { value: "mixed", label: "Articles and Bible" },
  { value: "bible", label: "Bible only" },
];

const navLinks: ReadonlyArray<{
  readonly id: typeof LinkTarget.Type;
  readonly title: string;
  readonly detail: string;
}> = [
  {
    id: "ReadingRoom",
    title: "Reading room",
    detail: "Goals, pace and recent reading",
  },
  {
    id: "Dictionary",
    title: "Dictionary",
    detail: "Look up words and review saved entries",
  },
  {
    id: "Ideas",
    title: "Idea map",
    detail: "Connected thoughts across your reading",
  },
  {
    id: "Ask",
    title: "Ask",
    detail: "Questions across your library",
  },
  {
    id: "Sources",
    title: "Sources",
    detail: "Feeds, health and Readwise Reader",
  },
  {
    id: "GuestLibrary",
    title: "On this device",
    detail: "Local texts and offline reading",
  },
  {
    id: "Server",
    title: "Server",
    detail: "Choose or check your Lyrid server",
  },
];

const Message = UiSchema.TaggedEnum({
  Back: {},
  OpenLink: { target: LinkTarget },
  Started: { status: AccountStatus, account: Schema.NullOr(Schema.String) },
  BindingChanged: { binding: Schema.NullOr(Schema.Finite) },
  Recheck: {},
  Loaded: { snapshot: SettingsSnapshot },
  LoadFailed: { message: Schema.String },
  Retry: {},
  AskSignOut: {},
  CancelSignOut: {},
  ConfirmSignOut: {},
  SignedOut: {},
  SignOutFailed: { message: Schema.String },
  ToggleBible: { enabled: Schema.Boolean },
  CancelDisableBible: {},
  ConfirmDisableBible: {},
  SelectScope: { scope: ReadingScope },
  SelectTranslation: { translation: Schema.String },
  TogglePicker: { picker: PickerKey },
  SelectModel: { role: ModelRole, model: Schema.NullOr(Schema.String) },
  ToggleCouncil: { enabled: Schema.Boolean },
  SelectVoice: { voice: Schema.String },
  RetrySetting: {},
  SettingSaved: { snapshot: SettingsSnapshot },
  SettingFailed: { message: Schema.String },
  TokenNameChanged: { value: Schema.String },
  CreateToken: {},
  TokenCreated: {
    account: Schema.NullOr(Schema.String),
    id: Schema.String,
    token: Schema.Redacted(Schema.String),
    tokens: Schema.NullOr(Schema.Array(AppToken)),
  },
  TokenCreateFailed: { message: Schema.String },
  DismissCreatedToken: {},
  AskRevokeToken: { tokenId: Schema.String },
  CancelRevokeToken: {},
  ConfirmRevokeToken: { tokenId: Schema.String },
  TokenRevoked: { tokenId: Schema.String },
  TokenRevokeFailed: { message: Schema.String },
  ProviderDraftChanged: {
    provider: ProviderId,
    value: Schema.Redacted(Schema.String),
  },
  AskConnectProvider: { provider: ProviderId },
  CancelConnectProvider: {},
  ConfirmConnectProvider: { provider: ProviderId },
  ProviderSaved: { provider: ProviderId, snapshot: SettingsSnapshot },
  ProviderFailed: { provider: ProviderId, message: Schema.String },
  AskRemoveProvider: { provider: ProviderId },
  CancelRemoveProvider: {},
  ConfirmRemoveProvider: { provider: ProviderId },
  ProviderRemoved: { provider: ProviderId, snapshot: SettingsSnapshot },
  ToggleHaptics: { enabled: Schema.Boolean },
  ToggleSound: { enabled: Schema.Boolean },
  TestFeedback: {},
  ReduceMotionChanged: { enabled: Schema.Boolean },
});

const accountChanged = new AccountApiError({
  reason: "failed",
  message: "Your account changed. Try again.",
});

const fetchSnapshot = (api: typeof AccountApi.Service) =>
  Effect.gen(function* () {
    const account = yield* api.account;
    const origin = yield* api.origin.pipe(Effect.orElseSucceed(() => null));
    const [reader, bible, models, voices, tokens, credentials, capabilities] =
      yield* Effect.all(
        [
          api.query("auth:currentReader", {}, Schema.NullOr(ReaderIdentity)),
          api.query("bible:preferences", {}, BiblePreferences),
          api.query("userSettings:getModels", {}, ModelCatalogue),
          api.query("userSettings:getSpeechVoice", {}, VoiceCatalogue),
          api.query("apiTokens:list", {}, Schema.Array(AppToken)),
          api.query(
            "providerCredentials:list",
            {},
            Schema.Array(SavedCredential),
          ),
          api.query(
            "providerCredentials:capabilities",
            {},
            ProviderCapabilities,
          ),
        ],
        { concurrency: "unbounded" },
      );
    const translations = bible.enabled
      ? yield* api.query(
          "bible:translations",
          {},
          Schema.Array(BibleTranslation),
        )
      : [];
    if ((yield* api.account) !== account) return yield* accountChanged;
    return {
      account,
      origin,
      reader,
      bible,
      translations,
      models,
      voices,
      tokens,
      credentials,
      unavailableProviders: capabilities.unavailable ?? [],
    };
  });

class Start extends Command.Service<Start>()("Settings.start", {
  success: Message.cases.Started,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        Effect.gen(function* () {
          const status = yield* api.start;
          const account = yield* api.account;
          return Message.Started({ status, account });
        }),
    ),
  );
}

class LoadSettings extends Command.Service<LoadSettings>()("Settings.load", {
  success: Schema.Union([Message.cases.Loaded, Message.cases.LoadFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        fetchSnapshot(api).pipe(
          Effect.match({
            onSuccess: (snapshot) => Message.Loaded({ snapshot }),
            onFailure: ({ message }) => Message.LoadFailed({ message }),
          }),
        ),
    ),
  );
}

class SignOut extends Command.Service<SignOut>()("Settings.signOut", {
  args: { account: Schema.NullOr(Schema.String) },
  success: Schema.Union([
    Message.cases.SignedOut,
    Message.cases.SignOutFailed,
    Message.cases.Recheck,
  ]),
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ account }) =>
          Effect.gen(function* () {
            if ((yield* api.account) !== account) return Message.Recheck();
            return yield* api.signOut.pipe(
              Effect.match({
                onSuccess: () => Message.SignedOut(),
                onFailure: () =>
                  Message.SignOutFailed({
                    message:
                      "Signing out didn't go through. Check your connection and try again.",
                  }),
              }),
            );
          }),
    ),
  );
}

class SaveSetting extends Command.Service<SaveSetting>()(
  "Settings.saveSetting",
  {
    args: { change: RetryableSetting },
    success: Schema.Union([
      Message.cases.SettingSaved,
      Message.cases.SettingFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(AccountApi, (api) => ({ change }) => {
      const mutation = RetryableSetting.match(change, {
        BibleEnabled: ({ enabled }) =>
          api.mutation("bible:setPreferences", { enabled }, Schema.Null),
        BibleScope: ({ scope }) =>
          api.mutation("bible:setPreferences", { scope }, Schema.Null),
        BibleTranslation: ({ translation }) =>
          api.mutation("bible:setPreferences", { translation }, Schema.Null),
        Model: ({ role, model }) =>
          api.mutation("userSettings:setModel", { role, model }, Schema.Null),
        Voice: ({ voice }) =>
          api.mutation("userSettings:setSpeechVoice", { voice }, Schema.Null),
      });
      return mutation.pipe(
        Effect.andThen(fetchSnapshot(api)),
        Effect.match({
          onSuccess: (snapshot) => Message.SettingSaved({ snapshot }),
          onFailure: ({ message }) => Message.SettingFailed({ message }),
        }),
      );
    }),
  );
}

class CreateAppToken extends Command.Service<CreateAppToken>()(
  "Settings.createToken",
  {
    args: { name: Schema.String },
    success: Schema.Union([
      Message.cases.TokenCreated,
      Message.cases.TokenCreateFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ name }) =>
          Effect.gen(function* () {
            const account = yield* api.account;
            const created = yield* api.action(
              "apiTokens:create",
              { name },
              CreatedToken,
            );
            const tokens = yield* api
              .query("apiTokens:list", {}, Schema.Array(AppToken))
              .pipe(Effect.orElseSucceed(() => null));
            return Message.TokenCreated({
              account,
              id: created.id,
              token: Redacted.make(created.token),
              tokens,
            });
          }).pipe(
            Effect.catch(({ message }) =>
              Effect.succeed(Message.TokenCreateFailed({ message })),
            ),
          ),
    ),
  );
}

class RevokeAppToken extends Command.Service<RevokeAppToken>()(
  "Settings.revokeToken",
  {
    args: { tokenId: Schema.String },
    success: Schema.Union([
      Message.cases.TokenRevoked,
      Message.cases.TokenRevokeFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ tokenId }) =>
          api.mutation("apiTokens:revoke", { tokenId }, Schema.Null).pipe(
            Effect.match({
              onSuccess: () => Message.TokenRevoked({ tokenId }),
              onFailure: ({ message }) =>
                Message.TokenRevokeFailed({ message }),
            }),
          ),
    ),
  );
}

class ConnectProvider extends Command.Service<ConnectProvider>()(
  "Settings.connectProvider",
  {
    args: {
      provider: ProviderId,
      apiKey: Schema.NullOr(Schema.Redacted(Schema.String)),
      updatedAt: Schema.NullOr(Schema.Finite),
    },
    success: Schema.Union([
      Message.cases.ProviderSaved,
      Message.cases.ProviderFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(AccountApi, (api) => ({ provider, apiKey, updatedAt }) => {
      const saveEffect =
        updatedAt !== null
          ? api.mutation(
              "providerCredentials:allowSaved",
              { provider, updatedAt, allowProcessing: true },
              Schema.Null,
            )
          : api.action(
              "providerCredentials:save",
              {
                provider,
                apiKey: apiKey === null ? "" : Redacted.value(apiKey),
                allowProcessing: true,
              },
              SavedKeyReply,
            );
      return saveEffect.pipe(
        Effect.andThen(fetchSnapshot(api)),
        Effect.match({
          onSuccess: (snapshot) =>
            Message.ProviderSaved({ provider, snapshot }),
          onFailure: ({ message }) =>
            Message.ProviderFailed({ provider, message }),
        }),
      );
    }),
  );
}

class RemoveProvider extends Command.Service<RemoveProvider>()(
  "Settings.removeProvider",
  {
    args: { provider: ProviderId },
    success: Schema.Union([
      Message.cases.ProviderRemoved,
      Message.cases.ProviderFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ provider }) =>
          api
            .mutation("providerCredentials:remove", { provider }, Schema.Null)
            .pipe(
              Effect.andThen(fetchSnapshot(api)),
              Effect.match({
                onSuccess: (snapshot) =>
                  Message.ProviderRemoved({ provider, snapshot }),
                onFailure: ({ message }) =>
                  Message.ProviderFailed({ provider, message }),
              }),
            ),
    ),
  );
}

function routeFor(target: typeof LinkTarget.Type) {
  switch (target) {
    case "ReadingRoom":
      return AppRoute.ReadingRoom();
    case "Dictionary":
      return AppRoute.Dictionary();
    case "Ideas":
      return AppRoute.Ideas();
    case "Ask":
      return AppRoute.Ask();
    case "Sources":
      return AppRoute.Sources();
    case "GuestLibrary":
      return AppRoute.GuestLibrary();
    case "Server":
      return AppRoute.Server();
    case "SignIn":
      return AppRoute.SignIn();
  }
}

function modelLabel(
  catalogue: typeof ModelCatalogue.Type,
  model: typeof ModelItem.Type,
): string {
  const providers = new Set(catalogue.available.map((item) => item.provider));
  if (providers.size <= 1) return model.name;
  const provider = providerNames[model.provider] ?? model.provider;
  return `${model.name} (${provider})`;
}

function isCouncilActive(catalogue: typeof ModelCatalogue.Type): boolean {
  return catalogue.panels.some(
    (panel) => panel.id === catalogue.selected.annotations,
  );
}

const emptyDrafts = {
  openrouter: Redacted.make(""),
  openai: Redacted.make(""),
  anthropic: Redacted.make(""),
};

const emptyAccount = {
  snapshot: null,
  problem: null,
  confirmSignOut: false,
  signingOut: false,
  signOutProblem: null,
  confirmDisableBible: false,
  savingSetting: false,
  settingProblem: null,
  lastSettingChange: null,
  openPicker: null,
  previousSingleReader: null,
  tokenName: "",
  tokenBusy: false,
  tokenProblem: null,
  createdToken: null,
  confirmRevokeTokenId: null,
  providerDrafts: emptyDrafts,
  confirmConnectProvider: null,
  confirmRemoveProvider: null,
  providerBusy: null,
  providerProblem: null,
};

const SettingsView = Native.component({
  name: "SettingsView",
  props: Schema.Struct({
    canGoBack: Schema.Boolean,
    active: Schema.Boolean,
  }),
  model: Schema.Struct({
    status: Schema.NullOr(AccountStatus),
    account: Schema.NullOr(Schema.String),
    binding: Schema.NullOr(Schema.Finite),
    loading: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    snapshot: Schema.NullOr(SettingsSnapshot),
    confirmSignOut: Schema.Boolean,
    signingOut: Schema.Boolean,
    signOutProblem: Schema.NullOr(Schema.String),
    signedOutNotice: Schema.NullOr(Schema.String),
    confirmDisableBible: Schema.Boolean,
    savingSetting: Schema.Boolean,
    settingProblem: Schema.NullOr(Schema.String),
    lastSettingChange: Schema.NullOr(RetryableSetting),
    openPicker: Schema.NullOr(PickerKey),
    previousSingleReader: Schema.NullOr(Schema.String),
    tokenName: Schema.String,
    tokenBusy: Schema.Boolean,
    tokenProblem: Schema.NullOr(Schema.String),
    createdToken: Schema.NullOr(
      Schema.Struct({
        id: Schema.String,
        token: Schema.Redacted(Schema.String),
      }),
    ),
    confirmRevokeTokenId: Schema.NullOr(Schema.String),
    providerDrafts: Schema.Struct({
      openrouter: Schema.Redacted(Schema.String),
      openai: Schema.Redacted(Schema.String),
      anthropic: Schema.Redacted(Schema.String),
    }),
    confirmConnectProvider: Schema.NullOr(ProviderId),
    confirmRemoveProvider: Schema.NullOr(ProviderId),
    providerBusy: Schema.NullOr(ProviderId),
    providerProblem: Schema.NullOr(
      Schema.Struct({ provider: ProviderId, message: Schema.String }),
    ),
    haptics: Schema.Boolean,
    sound: Schema.Boolean,
    feedbackTested: Schema.Boolean,
    reduceMotion: Schema.Boolean,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      status: null,
      account: null,
      binding: null,
      loading: false,
      problem: null,
      snapshot: null,
      confirmSignOut: false,
      signingOut: false,
      signOutProblem: null,
      signedOutNotice: null,
      confirmDisableBible: false,
      savingSetting: false,
      settingProblem: null,
      lastSettingChange: null,
      openPicker: null,
      previousSingleReader: null,
      tokenName: "",
      tokenBusy: false,
      tokenProblem: null,
      createdToken: null,
      confirmRevokeTokenId: null,
      providerDrafts: emptyDrafts,
      confirmConnectProvider: null,
      confirmRemoveProvider: null,
      providerBusy: null,
      providerProblem: null,
      haptics: true,
      sound: false,
      feedbackTested: false,
      reduceMotion: false,
    }).run(Start.make({})),
  onPropsChange: (props, previous) =>
    props.active && !previous.active ? Message.Recheck() : undefined,
  subscriptions: () => [
    watchActiveAccount("settings-account", (account) =>
      Message.BindingChanged({ binding: account?.id ?? null }),
    ),
    AccessibilityInfo.onChange("reduceMotion", (enabled) =>
      Message.ReduceMotionChanged({ enabled }),
    ),
  ],
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    OpenLink: ($, { target }) =>
      $.run(Router.push(AppRoute, routeFor(target)).pipe(Command.asNoop)),
    Started: ($, { status, account }) => {
      const kept =
        account === $.model.account || status === "offline"
          ? $.model
          : { ...$.model, ...emptyAccount, account };
      return status === "signed_in"
        ? $.set({
            ...kept,
            status,
            loading: true,
            problem: null,
            signedOutNotice: null,
          }).run(LoadSettings.make({}))
        : $.set({ ...kept, status, loading: false, snapshot: null });
    },
    BindingChanged: ($, { binding }) => {
      if (binding === $.model.binding) return $;
      const next = $.evolve({ binding });
      return $.model.status === null
        ? next
        : next
            .evolve({ status: null, snapshot: null, confirmSignOut: false })
            .run(Start.make({}));
    },
    Recheck: ($) =>
      $.evolve({
        status: null,
        snapshot: null,
        problem: null,
        signingOut: false,
        confirmSignOut: false,
      }).run(Start.make({})),
    Loaded: ($, { snapshot }) =>
      snapshot.account === $.model.account
        ? $.evolve({ loading: false, problem: null, snapshot })
        : $.evolve({ status: null, snapshot: null }).run(Start.make({})),
    LoadFailed: ($, { message }) =>
      $.evolve({
        loading: false,
        problem: message,
      }),
    Retry: ($) => $.evolve({ problem: null }).run(Start.make({})),
    AskSignOut: ($) =>
      $.model.signingOut
        ? $
        : $.evolve({ confirmSignOut: true, signOutProblem: null }),
    CancelSignOut: ($) =>
      $.model.signingOut
        ? $
        : $.evolve({ confirmSignOut: false, signOutProblem: null }),
    ConfirmSignOut: ($) =>
      $.model.signingOut
        ? $
        : $.evolve({ signingOut: true, signOutProblem: null }).run(
            SignOut.make({ account: $.model.account }),
          ),
    SignedOut: ($) =>
      $.evolve({
        status: "signed_out",
        account: null,
        loading: false,
        problem: null,
        snapshot: null,
        confirmSignOut: false,
        signingOut: false,
        signOutProblem: null,
        signedOutNotice:
          "You are signed out. Your account downloads stay locked on this device until you sign in again.",
        confirmDisableBible: false,
        savingSetting: false,
        settingProblem: null,
        lastSettingChange: null,
        openPicker: null,
        tokenName: "",
        tokenProblem: null,
        createdToken: null,
        confirmRevokeTokenId: null,
        providerDrafts: emptyDrafts,
        confirmConnectProvider: null,
        confirmRemoveProvider: null,
        providerBusy: null,
        providerProblem: null,
      }),
    SignOutFailed: ($, { message }) =>
      $.evolve({
        signingOut: false,
        signOutProblem: message,
      }),
    ToggleBible: ($, { enabled }) => {
      if ($.model.savingSetting) return $;
      if (!enabled) return $.evolve({ confirmDisableBible: true });
      const change = RetryableSetting.BibleEnabled({ enabled: true });
      return $.evolve({
        savingSetting: true,
        settingProblem: null,
        lastSettingChange: change,
      }).run(SaveSetting.make({ change }));
    },
    CancelDisableBible: ($) =>
      $.model.savingSetting ? $ : $.evolve({ confirmDisableBible: false }),
    ConfirmDisableBible: ($) => {
      if ($.model.savingSetting) return $;
      const change = RetryableSetting.BibleEnabled({ enabled: false });
      return $.evolve({
        confirmDisableBible: false,
        savingSetting: true,
        settingProblem: null,
        lastSettingChange: change,
        openPicker:
          $.model.openPicker === "translation" ? null : $.model.openPicker,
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
        openPicker: null,
      }).run(SaveSetting.make({ change }));
    },
    TogglePicker: ($, { picker }) =>
      $.evolve({
        openPicker: $.model.openPicker === picker ? null : picker,
      }),
    SelectModel: ($, { role, model }) => {
      if ($.model.savingSetting) return $;
      const change = RetryableSetting.Model({ role, model });
      return $.evolve({
        savingSetting: true,
        settingProblem: null,
        lastSettingChange: change,
        openPicker: null,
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
        openPicker: null,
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
    TokenNameChanged: ($, { value }) =>
      $.evolve({ tokenName: value, tokenProblem: null }),
    CreateToken: ($) => {
      const name = $.model.tokenName.trim();
      if ($.model.tokenBusy || name.length === 0) return $;
      return $.evolve({ tokenBusy: true, tokenProblem: null }).run(
        CreateAppToken.make({ name }),
      );
    },
    TokenCreated: ($, { account, id, token, tokens }) => {
      if (account !== $.model.account) return $;
      return $.evolve({
        tokenName: "",
        tokenBusy: false,
        tokenProblem: null,
        createdToken: { id, token },
        snapshot:
          $.model.snapshot === null || tokens === null
            ? $.model.snapshot
            : { ...$.model.snapshot, tokens },
      });
    },
    TokenCreateFailed: ($, { message }) =>
      $.evolve({ tokenBusy: false, tokenProblem: message }),
    DismissCreatedToken: ($) => $.evolve({ createdToken: null }),
    AskRevokeToken: ($, { tokenId }) =>
      $.model.tokenBusy
        ? $
        : $.evolve({ confirmRevokeTokenId: tokenId, tokenProblem: null }),
    CancelRevokeToken: ($) =>
      $.model.tokenBusy ? $ : $.evolve({ confirmRevokeTokenId: null }),
    ConfirmRevokeToken: ($, { tokenId }) =>
      $.model.tokenBusy
        ? $
        : $.evolve({ tokenBusy: true, tokenProblem: null }).run(
            RevokeAppToken.make({ tokenId }),
          ),
    TokenRevoked: ($, { tokenId }) =>
      $.evolve({
        tokenBusy: false,
        tokenProblem: null,
        confirmRevokeTokenId: null,
        createdToken:
          $.model.createdToken?.id === tokenId ? null : $.model.createdToken,
        snapshot:
          $.model.snapshot === null
            ? null
            : {
                ...$.model.snapshot,
                tokens: $.model.snapshot.tokens.filter(
                  (token) => token.id !== tokenId,
                ),
              },
      }),
    TokenRevokeFailed: ($, { message }) =>
      $.evolve({
        tokenBusy: false,
        tokenProblem: message,
        confirmRevokeTokenId: null,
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
      if (!saved && draft.length === 0) return $;
      return $.evolve({
        confirmConnectProvider: provider,
        confirmRemoveProvider: null,
        providerProblem: null,
      });
    },
    CancelConnectProvider: ($) =>
      $.model.providerBusy !== null
        ? $
        : $.evolve({ confirmConnectProvider: null }),
    ConfirmConnectProvider: ($, { provider }) => {
      if ($.model.providerBusy !== null) return $;
      const saved = $.model.snapshot?.credentials.find(
        (item) => item.provider === provider,
      );
      const draft = Redacted.value($.model.providerDrafts[provider]).trim();
      if (saved && saved.needsPermission === true) {
        return $.evolve({
          providerBusy: provider,
          confirmConnectProvider: null,
          providerProblem: null,
        }).run(
          ConnectProvider.make({
            provider,
            apiKey: null,
            updatedAt: saved.updatedAt,
          }),
        );
      }
      if (draft.length === 0) return $;
      return $.evolve({
        providerBusy: provider,
        confirmConnectProvider: null,
        providerProblem: null,
      }).run(
        ConnectProvider.make({
          provider,
          apiKey: Redacted.make(draft),
          updatedAt: null,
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
    AskRemoveProvider: ($, { provider }) =>
      $.model.providerBusy !== null
        ? $
        : $.evolve({
            confirmRemoveProvider: provider,
            confirmConnectProvider: null,
            providerProblem: null,
          }),
    CancelRemoveProvider: ($) =>
      $.model.providerBusy !== null
        ? $
        : $.evolve({ confirmRemoveProvider: null }),
    ConfirmRemoveProvider: ($, { provider }) =>
      $.model.providerBusy !== null
        ? $
        : $.evolve({
            providerBusy: provider,
            confirmRemoveProvider: null,
            providerProblem: null,
          }).run(RemoveProvider.make({ provider })),
    ProviderRemoved: ($, { snapshot }) =>
      snapshot.account === $.model.account
        ? $.evolve({ providerBusy: null, providerProblem: null, snapshot })
        : $,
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
  },
  view: (h, model) => {
    const snapshot = model.snapshot;
    const reader = snapshot?.reader ?? null;
    const models = snapshot?.models ?? null;
    const voices = snapshot?.voices ?? null;
    const bible = snapshot?.bible ?? null;
    const council = models !== null && isCouncilActive(models);

    const renderModelPicker = (
      title: string,
      role: typeof ModelRole.Type,
      catalogue: typeof ModelCatalogue.Type,
    ) => {
      const override = catalogue.overrides[role] ?? null;
      const chosen = catalogue.available.find((item) => item.id === override);
      const currentName =
        chosen !== undefined ? modelLabel(catalogue, chosen) : "Automatic";
      const isOpen = model.openPicker === role;
      return h.view
        .key(`model-${role}`)
        .style({ gap: 8 })
        .children(
          h.view
            .style({
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
            })
            .children(
              h.view.style({ flex: 1, gap: 2 }).children(
                h.text
                  .style({
                    color: colors.ink,
                    fontSize: 17,
                    fontWeight: "500",
                  })
                  .children(title),
                caption(h, currentName),
              ),
              button(
                h,
                isOpen ? "Close" : "Change",
                Message.TogglePicker({ picker: role }),
                { disabled: model.savingSetting },
              ),
            ),
          isOpen &&
            h.view.style({ gap: 8 }).children(
              choiceRow(h, {
                id: `${role}-auto`,
                label: "Automatic",
                selected: chosen === undefined,
                disabled: model.savingSetting,
                onPress: Message.SelectModel({ role, model: null }),
              }),
              ...catalogue.available.map((item) =>
                choiceRow(h, {
                  id: `${role}-${item.id}`,
                  label: modelLabel(catalogue, item),
                  selected: chosen?.id === item.id,
                  disabled: model.savingSetting,
                  onPress: Message.SelectModel({ role, model: item.id }),
                }),
              ),
            ),
        );
    };

    const visibleProviders =
      snapshot === null
        ? []
        : ProviderInfoList.filter(
            (provider) =>
              !snapshot.unavailableProviders.includes(provider.id) ||
              snapshot.credentials.some(
                (item) => item.provider === provider.id,
              ),
          );

    const selectedVoice =
      voices?.voices.find((voice) => voice.id === voices.selected) ?? null;

    return page(h).children(
      scrollBody(h).children(
        h.props.canGoBack && button(h, "Back", Message.Back()),
        heading(h, "More"),

        section(h, "Account"),
        model.status === null && caption(h, "Opening your settings..."),
        model.status === "no_server" &&
          card(h).children(
            body(h, "Connect your Lyrid server to sync your account."),
            button(
              h,
              "Connect your account",
              Message.OpenLink({ target: "Server" }),
              { primary: true },
            ),
          ),
        model.status === "signed_out" &&
          card(h).children(
            model.signedOutNotice !== null && body(h, model.signedOutNotice),
            model.signedOutNotice === null &&
              body(h, "Sign in to see your account and reading settings."),
            button(h, "Sign in", Message.OpenLink({ target: "SignIn" }), {
              primary: true,
            }),
          ),
        model.status === "offline" &&
          card(h).children(
            alert(
              h,
              "Could not reach your server. Check your connection and try again.",
            ),
            button(h, "Try again", Message.Retry()),
          ),
        model.status === "signed_in" &&
          model.loading &&
          snapshot === null &&
          caption(h, "Loading your account..."),
        model.status === "signed_in" &&
          model.problem !== null &&
          card(h).children(
            alert(h, model.problem),
            button(h, "Try again", Message.Retry()),
          ),
        model.status === "signed_in" &&
          snapshot !== null &&
          card(h).children(
            reader !== null &&
              h.view.style({ gap: 4 }).children(
                h.text
                  .style({
                    color: colors.ink,
                    fontSize: 20,
                    fontWeight: "600",
                  })
                  .children(
                    reader.name.trim().length > 0 ? reader.name : reader.email,
                  ),
                caption(
                  h,
                  reader.isOwner ? `${reader.email} (Owner)` : reader.email,
                ),
              ),
            reader === null && caption(h, "Signed in"),
            snapshot.origin !== null &&
              caption(h, `Server: ${snapshot.origin}`),
            !model.confirmSignOut &&
              button(h, "Sign out", Message.AskSignOut(), {
                danger: true,
                disabled: model.signingOut,
              }),
            model.confirmSignOut &&
              confirmBox(h, {
                title: "Sign out of Lyrid on this device?",
                detail:
                  "Your account downloads stay here, locked, until you sign in again.",
                confirmLabel: model.signingOut ? "Signing out..." : "Sign out",
                onConfirm: Message.ConfirmSignOut(),
                onCancel: Message.CancelSignOut(),
                danger: true,
                busy: model.signingOut,
                error: model.signOutProblem,
              }),
          ),

        section(h, "Explore"),
        h.view.children(
          ...navLinks.map((link) =>
            row(h, {
              id: link.id,
              title: link.title,
              detail: link.detail,
              onPress: Message.OpenLink({ target: link.id }),
            }),
          ),
        ),

        model.status === "signed_in" &&
          snapshot !== null &&
          h.view.style({ gap: 18 }).children(
            section(h, "Reader settings"),
            model.settingProblem !== null &&
              card(h).children(
                alert(h, model.settingProblem),
                model.lastSettingChange !== null &&
                  button(h, "Try again", Message.RetrySetting(), {
                    disabled: model.savingSetting,
                  }),
              ),
            model.savingSetting && caption(h, "Saving setting..."),
            bible !== null &&
              card(h).children(
                h.text
                  .style({ color: colors.ink, fontSize: 18, fontWeight: "600" })
                  .children("Bible"),
                toggleRow(h, {
                  label: "Bible reading",
                  checked: bible.enabled,
                  disabled: model.savingSetting,
                  onToggle: (enabled) => Message.ToggleBible({ enabled }),
                }),
                model.confirmDisableBible &&
                  confirmBox(h, {
                    title: "Turn off Bible reading and stop pending studies?",
                    detail:
                      "Pending Bible studies will stop. You can turn Bible reading back on anytime.",
                    confirmLabel: "Turn off Bible reading",
                    onConfirm: Message.ConfirmDisableBible(),
                    onCancel: Message.CancelDisableBible(),
                    danger: true,
                    busy: model.savingSetting,
                  }),
                bible.enabled &&
                  h.view.style({ gap: 10 }).children(
                    caption(h, "Look in"),
                    ...scopeOptions.map((option) =>
                      choiceRow(h, {
                        id: `scope-${option.value}`,
                        label: option.label,
                        selected: bible.scope === option.value,
                        disabled: model.savingSetting,
                        onPress: Message.SelectScope({ scope: option.value }),
                      }),
                    ),
                    snapshot.translations.length > 0 &&
                      h.view.style({ gap: 8 }).children(
                        h.view
                          .style({
                            flexDirection: "row",
                            justifyContent: "space-between",
                            alignItems: "center",
                            gap: 12,
                          })
                          .children(
                            h.view.style({ flex: 1, gap: 2 }).children(
                              h.text
                                .style({
                                  color: colors.ink,
                                  fontSize: 17,
                                  fontWeight: "500",
                                })
                                .children("Translation"),
                              caption(
                                h,
                                snapshot.translations.find(
                                  (item) => item.code === bible.translation,
                                )?.name ?? bible.translation,
                              ),
                            ),
                            button(
                              h,
                              model.openPicker === "translation"
                                ? "Close"
                                : "Change",
                              Message.TogglePicker({ picker: "translation" }),
                              { disabled: model.savingSetting },
                            ),
                          ),
                        model.openPicker === "translation" &&
                          h.view.style({ gap: 8 }).children(
                            ...snapshot.translations.map((translation) =>
                              choiceRow(h, {
                                id: `translation-${translation.code}`,
                                label: translation.available
                                  ? translation.name
                                  : `${translation.name}, not available`,
                                selected:
                                  bible.translation === translation.code,
                                disabled:
                                  model.savingSetting || !translation.available,
                                onPress: Message.SelectTranslation({
                                  translation: translation.code,
                                }),
                              }),
                            ),
                          ),
                      ),
                  ),
              ),

            models !== null &&
              card(h).children(
                h.text
                  .style({ color: colors.ink, fontSize: 18, fontWeight: "600" })
                  .children("Account models"),
                models.available.length === 0 &&
                  caption(
                    h,
                    "Connect a reading service below to choose models for annotations, quick answers and deep study.",
                  ),
                models.available.length > 0 &&
                  h.view.style({ gap: 14 }).children(
                    !council &&
                      renderModelPicker("Annotations", "annotations", models),
                    renderModelPicker("Quick answers", "quick", models),
                    renderModelPicker("Deep study", "deep", models),
                    models.panels[0] !== undefined &&
                      toggleRow(h, {
                        label: "Council of readers",
                        detail: `${models.panels[0].name}. Each one reads the piece, then one checks what they found and writes the margin, the summary and the idea map. It costs several times more than one model.`,
                        checked: council,
                        disabled: model.savingSetting,
                        onToggle: (enabled) =>
                          Message.ToggleCouncil({ enabled }),
                      }),
                  ),
              ),

            voices !== null &&
              card(h).children(
                h.text
                  .style({ color: colors.ink, fontSize: 18, fontWeight: "600" })
                  .children("Account voice"),
                voices.voices.length === 0 &&
                  caption(h, "No account voices are available right now."),
                voices.voices.length > 0 &&
                  h.view.style({ gap: 8 }).children(
                    h.view
                      .style({
                        flexDirection: "row",
                        justifyContent: "space-between",
                        alignItems: "center",
                        gap: 12,
                      })
                      .children(
                        h.view.style({ flex: 1, gap: 2 }).children(
                          h.text
                            .style({
                              color: colors.ink,
                              fontSize: 17,
                              fontWeight: "500",
                            })
                            .children(
                              selectedVoice === null || !selectedVoice.available
                                ? "Choose a voice"
                                : selectedVoice.name,
                            ),
                          caption(
                            h,
                            selectedVoice?.character ??
                              "An account voice sends text to your chosen service.",
                          ),
                        ),
                        button(
                          h,
                          model.openPicker === "voice" ? "Close" : "Change",
                          Message.TogglePicker({ picker: "voice" }),
                          { disabled: model.savingSetting },
                        ),
                      ),
                    model.openPicker === "voice" &&
                      h.view.style({ gap: 8 }).children(
                        ...voices.voices.map((voice) =>
                          choiceRow(h, {
                            id: `voice-${voice.id}`,
                            label: voice.available
                              ? voice.name
                              : `${voice.name}, not available`,
                            detail: voice.character,
                            selected: voices.selected === voice.id,
                            disabled: model.savingSetting || !voice.available,
                            onPress: Message.SelectVoice({ voice: voice.id }),
                          }),
                        ),
                      ),
                  ),
              ),

            section(h, "Reading services"),
            caption(
              h,
              "Lyrid encrypts your keys in your account. Saved keys are never shown here.",
            ),
            visibleProviders.length === 0 &&
              card(h).children(
                body(
                  h,
                  "This account can't connect additional services. You can still use device voices and search for exact words.",
                ),
              ),
            ...visibleProviders.map((provider) => {
              const saved = snapshot.credentials.find(
                (item) => item.provider === provider.id,
              );
              const blocked = snapshot.unavailableProviders.includes(
                provider.id,
              );
              const paused = saved?.needsPermission === true;
              const statusText = providerStatus(
                saved !== undefined,
                blocked,
                paused,
              );
              const draft = Redacted.value(model.providerDrafts[provider.id]);
              const isBusy = model.providerBusy !== null;
              const isThisBusy = model.providerBusy === provider.id;
              const problem =
                model.providerProblem?.provider === provider.id
                  ? model.providerProblem.message
                  : null;
              return card(h)
                .key(`provider-${provider.id}`)
                .children(
                  h.view.style({ gap: 4 }).children(
                    h.text
                      .style({
                        color: colors.ink,
                        fontSize: 18,
                        fontWeight: "600",
                      })
                      .children(provider.name),
                    caption(h, provider.hint),
                    body(
                      h,
                      saved !== undefined
                        ? `${statusText}, key ending ${saved.last4}`
                        : statusText,
                    ),
                  ),
                  saved !== undefined &&
                    h.view.style({ gap: 10 }).children(
                      paused &&
                        !blocked &&
                        model.confirmConnectProvider !== provider.id &&
                        button(
                          h,
                          isThisBusy ? "Connecting..." : "Review access",
                          Message.AskConnectProvider({
                            provider: provider.id,
                          }),
                          { primary: true, disabled: isBusy },
                        ),
                      model.confirmConnectProvider === provider.id &&
                        confirmBox(h, {
                          title: `Allow ${provider.name} to use reading data?`,
                          detail: provider.disclosure,
                          confirmLabel: "Allow and connect",
                          onConfirm: Message.ConfirmConnectProvider({
                            provider: provider.id,
                          }),
                          onCancel: Message.CancelConnectProvider(),
                          busy: isBusy,
                        }),
                      model.confirmRemoveProvider !== provider.id &&
                        button(
                          h,
                          "Remove key",
                          Message.AskRemoveProvider({ provider: provider.id }),
                          { danger: true, disabled: isBusy },
                        ),
                      model.confirmRemoveProvider === provider.id &&
                        confirmBox(h, {
                          title: `Remove your ${provider.name} key?`,
                          detail:
                            "Features that need it stop until you add a key again.",
                          confirmLabel: isThisBusy ? "Removing..." : "Remove",
                          onConfirm: Message.ConfirmRemoveProvider({
                            provider: provider.id,
                          }),
                          onCancel: Message.CancelRemoveProvider(),
                          danger: true,
                          busy: isBusy,
                        }),
                    ),
                  saved === undefined &&
                    !blocked &&
                    h.view.style({ gap: 10 }).children(
                      h.input
                        .prop("accessibilityLabel", `${provider.name} API key`)
                        .prop("placeholder", `${provider.name} API key`)
                        .prop("value", draft)
                        .prop("secureTextEntry", true)
                        .prop("autoCapitalize", "none")
                        .prop("autoCorrect", false)
                        .prop("editable", !isBusy)
                        .style(inputStyle)
                        .on("input", ({ value }) =>
                          Message.ProviderDraftChanged({
                            provider: provider.id,
                            value: Redacted.make(value),
                          }),
                        ),
                      model.confirmConnectProvider !== provider.id &&
                        button(
                          h,
                          isThisBusy ? "Checking..." : "Connect",
                          Message.AskConnectProvider({
                            provider: provider.id,
                          }),
                          {
                            primary: true,
                            disabled: isBusy || draft.trim().length === 0,
                          },
                        ),
                      model.confirmConnectProvider === provider.id &&
                        confirmBox(h, {
                          title: `Allow ${provider.name} to use reading data?`,
                          detail: provider.disclosure,
                          confirmLabel: "Allow and connect",
                          onConfirm: Message.ConfirmConnectProvider({
                            provider: provider.id,
                          }),
                          onCancel: Message.CancelConnectProvider(),
                          busy: isBusy,
                        }),
                    ),
                  problem !== null && alert(h, problem),
                );
            }),

            section(h, "Connected apps"),
            caption(
              h,
              "A token lets another app add articles to your library and read your highlights on them. It can't read anything else or change your account.",
            ),
            model.createdToken !== null &&
              card(h).children(
                h.text
                  .style({ color: colors.ink, fontSize: 18, fontWeight: "600" })
                  .children("Copy this now"),
                caption(h, "This token isn't shown again."),
                h.text
                  .prop("selectable", true)
                  .style({
                    color: colors.ink,
                    fontSize: 15,
                    fontFamily: "Menlo",
                  })
                  .children(Redacted.value(model.createdToken.token)),
                button(h, "Done", Message.DismissCreatedToken(), {
                  primary: true,
                }),
              ),
            card(h).children(
              h.input
                .prop("accessibilityLabel", "App name")
                .prop("placeholder", "App name, for example mail on my laptop")
                .prop("value", model.tokenName)
                .prop("autoCorrect", false)
                .prop("editable", !model.tokenBusy)
                .style(inputStyle)
                .on("input", ({ value }) =>
                  Message.TokenNameChanged({ value }),
                ),
              button(
                h,
                model.tokenBusy ? "Creating..." : "Create token",
                Message.CreateToken(),
                {
                  primary: true,
                  disabled:
                    model.tokenBusy || model.tokenName.trim().length === 0,
                },
              ),
              model.tokenProblem !== null && alert(h, model.tokenProblem),
            ),
            snapshot.tokens.length === 0 &&
              caption(h, "No connected apps yet."),
            ...snapshot.tokens.map((token) => {
              const used =
                token.lastUsedAt !== null
                  ? `last used ${formatDay(token.lastUsedAt)}`
                  : "not used yet";
              const detail = `Ending ${token.last4}, created ${formatDay(token.createdAt)}, ${used}`;
              const confirming = model.confirmRevokeTokenId === token.id;
              return card(h)
                .key(`token-${token.id}`)
                .children(
                  h.text
                    .style({
                      color: colors.ink,
                      fontSize: 17,
                      fontWeight: "600",
                    })
                    .children(token.name),
                  caption(h, detail),
                  !confirming &&
                    button(
                      h,
                      "Revoke",
                      Message.AskRevokeToken({ tokenId: token.id }),
                      { danger: true, disabled: model.tokenBusy },
                    ),
                  confirming &&
                    confirmBox(h, {
                      title: `Revoke the token for ${token.name}?`,
                      detail:
                        "That app stops working with your library. Articles it added stay.",
                      confirmLabel: model.tokenBusy ? "Revoking..." : "Revoke",
                      onConfirm: Message.ConfirmRevokeToken({
                        tokenId: token.id,
                      }),
                      onCancel: Message.CancelRevokeToken(),
                      danger: true,
                      busy: model.tokenBusy,
                    }),
                );
            }),
          ),

        section(h, "Touch feedback"),
        card(h).children(
          toggleRow(h, {
            label: "Haptics",
            checked: model.haptics,
            onToggle: (enabled) => Message.ToggleHaptics({ enabled }),
          }),
          toggleRow(h, {
            label: "Soft tap sounds",
            checked: model.sound,
            onToggle: (enabled) => Message.ToggleSound({ enabled }),
          }),
          button(h, "Test feedback", Message.TestFeedback(), {
            disabled: !model.haptics && !model.sound,
          }),
          !model.haptics &&
            !model.sound &&
            caption(h, "Turn on Haptics or Soft tap sounds to test."),
          (model.haptics || model.sound) &&
            model.feedbackTested &&
            caption(
              h,
              model.reduceMotion
                ? "Touch feedback stays off while Reduce Motion is enabled."
                : "If you didn't feel a tap, check Sounds and Haptics in your device settings, or try soft tap sounds.",
            ),
          caption(
            h,
            "A brief response to your main actions, on this device only. There is none while Reduce Motion is on.",
          ),
        ),
      ),
    );
  },
});

export const SettingsScreen = Component.provide(
  SettingsView,
  Layer.mergeAll(
    Start.layer,
    LoadSettings.layer,
    SignOut.layer,
    SaveSetting.layer,
    CreateAppToken.layer,
    RevokeAppToken.layer,
    ConnectProvider.layer,
    RemoveProvider.layer,
  ),
);
