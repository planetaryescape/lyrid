import { Effect, Redacted, Schema } from "effect";
import { Command } from "effect/ui";
import { AccountApi, AccountApiError } from "../../account/AccountApi";
import { Message } from "./settingsMessage";
import {
  loadAskPreferences,
  saveDeviceOnly,
  saveMarginSuggestions,
} from "./askPreferences";
import { loadMeasuring, saveMeasuring } from "./readingTimePreference";
import {
  BiblePreferences,
  BibleTranslation,
  ChatGptState,
  ModelCatalogue,
  ProviderCapabilities,
  ProviderId,
  ReaderIdentity,
  RetryableSetting,
  SavedCredential,
  SavedKeyReply,
  VoiceCatalogue,
} from "./settingsModel";

const accountChanged = new AccountApiError({
  reason: "failed",
  message: "Your account changed. Try again.",
});

export const fetchSnapshot = (api: typeof AccountApi.Service) =>
  Effect.gen(function* () {
    const account = yield* api.account;
    const origin = yield* api.origin.pipe(Effect.orElseSucceed(() => null));
    const [reader, bible, models, voices, credentials, capabilities, chatgpt] =
      yield* Effect.all(
        [
          api.query("auth:currentReader", {}, Schema.NullOr(ReaderIdentity)),
          api.query("bible:preferences", {}, BiblePreferences),
          api.query("userSettings:getModels", {}, ModelCatalogue),
          api.query("userSettings:getSpeechVoice", {}, VoiceCatalogue),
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
          api
            .query("chatgpt:connection", {}, Schema.NullOr(ChatGptState))
            .pipe(Effect.orElseSucceed(() => null)),
        ],
        { concurrency: "unbounded" },
      );
    const ownerSetup = reader?.isOwner
      ? yield* api
          .query(
            "ownerSetup:status",
            {},
            Schema.Struct({ step: Schema.String }),
          )
          .pipe(
            Effect.map(({ step }) => step),
            Effect.orElseSucceed(() => null),
          )
      : null;
    const translations = bible.enabled
      ? yield* api.query(
          "bible:translations",
          {},
          Schema.Array(BibleTranslation),
        )
      : [];
    if ((yield* api.account) !== account) return yield* accountChanged;
    const countReading = yield* loadMeasuring(account);
    return {
      account,
      origin,
      reader,
      ownerSetup,
      bible,
      translations,
      models,
      voices,
      credentials,
      unavailableProviders: capabilities.unavailable ?? [],
      chatgpt,
      countReading,
    };
  });

export class Start extends Command.Service<Start>()("Settings.start", {
  success: Message.cases.Started,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AccountApi;
      return () =>
        Effect.gen(function* () {
          const status = yield* api.start;
          const account = yield* api.account;
          const origin =
            status === "no_server"
              ? null
              : yield* api.origin.pipe(Effect.orElseSucceed(() => null));
          const preferences = yield* loadAskPreferences;
          return Message.Started({
            status,
            account,
            origin,
            deviceOnly: preferences.deviceOnly,
            marginSuggestions: preferences.marginSuggestions,
          });
        });
    }),
  );
}

export class LoadSettings extends Command.Service<LoadSettings>()(
  "Settings.load",
  {
    success: Schema.Union([Message.cases.Loaded, Message.cases.LoadFailed]),
    mode: "switch",
  },
) {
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

export class SignOut extends Command.Service<SignOut>()("Settings.signOut", {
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

export class SaveSetting extends Command.Service<SaveSetting>()(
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

export class SaveCountReading extends Command.Service<SaveCountReading>()(
  "Settings.saveCountReading",
  {
    args: { account: Schema.String, enabled: Schema.Boolean },
    success: Message.cases.CountReadingSaved,
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ account, enabled }) =>
      saveMeasuring(account, enabled).pipe(
        Effect.as(Message.CountReadingSaved({ enabled })),
      ),
    ),
  );
}

export class SaveAskPreference extends Command.Service<SaveAskPreference>()(
  "Settings.saveAskPreference",
  {
    args: {
      key: Schema.Literals(["deviceOnly", "marginSuggestions"]),
      enabled: Schema.Boolean,
    },
    success: Message.cases.AskPreferenceSaved,
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ key, enabled }) =>
      (key === "deviceOnly"
        ? saveDeviceOnly(enabled)
        : saveMarginSuggestions(enabled)
      ).pipe(Effect.as(Message.AskPreferenceSaved())),
    ),
  );
}

export class ConnectProvider extends Command.Service<ConnectProvider>()(
  "Settings.connectProvider",
  {
    args: {
      provider: ProviderId,
      apiKey: Schema.NullOr(Schema.Redacted(Schema.String)),
      updatedAt: Schema.NullOr(Schema.Finite),
      allowProcessing: Schema.Boolean,
    },
    success: Schema.Union([
      Message.cases.ProviderSaved,
      Message.cases.ProviderFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ provider, apiKey, updatedAt, allowProcessing }) => {
          if (!allowProcessing) {
            return Effect.succeed(
              Message.ProviderFailed({
                provider,
                message:
                  "Allow processing to connect this service before saving the key.",
              }),
            );
          }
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
        },
    ),
  );
}

export class RemoveProvider extends Command.Service<RemoveProvider>()(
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
