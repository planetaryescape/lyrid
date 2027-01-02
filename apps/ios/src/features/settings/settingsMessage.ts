import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { AccountStatus } from "../../account/AccountApi";
import { ThemeName } from "../../ui/theme";
import {
  LinkTarget,
  ModelRole,
  Page,
  ProviderId,
  ReadingScope,
  SettingsSnapshot,
} from "./settingsModel";

const answer = {
  account: Schema.NullOr(Schema.String),
  confirmed: Schema.Boolean,
};

export const Message = UiSchema.TaggedEnum({
  Back: {},
  OpenPage: { page: Page },
  OpenLink: { target: LinkTarget },
  OpenAddress: { url: Schema.String },
  Started: {
    status: AccountStatus,
    account: Schema.NullOr(Schema.String),
    origin: Schema.NullOr(Schema.String),
  },
  BindingChanged: { binding: Schema.NullOr(Schema.Finite) },
  Recheck: {},
  Loaded: { snapshot: SettingsSnapshot },
  LoadFailed: { message: Schema.String },
  Retry: {},
  AskSignOut: {},
  SignOutAnswered: answer,
  SignedOut: {},
  SignOutFailed: { message: Schema.String },
  ToggleBible: { enabled: Schema.Boolean },
  DisableBibleAnswered: answer,
  SelectScope: { scope: ReadingScope },
  SelectTranslation: { translation: Schema.String },
  SelectModel: { role: ModelRole, model: Schema.NullOr(Schema.String) },
  ToggleCouncil: { enabled: Schema.Boolean },
  SelectVoice: { voice: Schema.String },
  RetrySetting: {},
  SettingSaved: { snapshot: SettingsSnapshot },
  SettingFailed: { message: Schema.String },
  ProviderDraftChanged: {
    provider: ProviderId,
    value: Schema.Redacted(Schema.String),
  },
  AskConnectProvider: { provider: ProviderId },
  ConnectProviderAnswered: { provider: ProviderId, ...answer },
  ProviderSaved: { provider: ProviderId, snapshot: SettingsSnapshot },
  ProviderFailed: { provider: ProviderId, message: Schema.String },
  AskRemoveProvider: { provider: ProviderId },
  RemoveProviderAnswered: { provider: ProviderId, ...answer },
  ProviderRemoved: { provider: ProviderId, snapshot: SettingsSnapshot },
  ToggleCountReading: { enabled: Schema.Boolean },
  CountReadingSaved: { enabled: Schema.Boolean },
  DeleteDraftChanged: { value: Schema.String },
  Delete: {},
  Deleted: { removed: Schema.Boolean },
  DeleteFailed: { message: Schema.String },
  ToggleHaptics: { enabled: Schema.Boolean },
  ToggleSound: { enabled: Schema.Boolean },
  TestFeedback: {},
  ReduceMotionChanged: { enabled: Schema.Boolean },
  Themed: { name: ThemeName },
});
