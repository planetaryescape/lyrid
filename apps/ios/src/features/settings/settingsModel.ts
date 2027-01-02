import { type Redacted, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { AccountStatus } from "../../account/AccountApi";

export const ReadingScope = Schema.Literals(["articles", "mixed", "bible"]);
export const ModelRole = Schema.Literals(["annotations", "quick", "deep"]);
export const ProviderId = Schema.Literals([
  "openrouter",
  "openai",
  "anthropic",
]);

export const ReaderIdentity = Schema.Struct({
  isOwner: Schema.Boolean,
  email: Schema.String,
  name: Schema.String,
});

export const BiblePreferences = Schema.Struct({
  enabled: Schema.Boolean,
  translation: Schema.String,
  scope: ReadingScope,
});

export const BibleTranslation = Schema.Struct({
  code: Schema.String,
  name: Schema.String,
  available: Schema.Boolean,
});

export const ModelItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  provider: Schema.String,
});

export const ModelCatalogue = Schema.Struct({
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

export const VoiceItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  character: Schema.String,
  provider: Schema.String,
  available: Schema.Boolean,
});

export const VoiceCatalogue = Schema.Struct({
  selected: Schema.String,
  voices: Schema.Array(VoiceItem),
});

export const SavedCredential = Schema.Struct({
  provider: ProviderId,
  last4: Schema.String,
  needsPermission: Schema.optionalKey(Schema.Boolean),
  updatedAt: Schema.Finite,
});

export const ProviderCapabilities = Schema.Struct({
  unavailable: Schema.optionalKey(Schema.Array(ProviderId)),
  chatgptAvailable: Schema.optionalKey(Schema.Literal(true)),
});

export const SavedKeyReply = Schema.Struct({
  provider: ProviderId,
  last4: Schema.String,
});

export const ChatGptStatus = Schema.Literals([
  "connected",
  "reconnect",
  "plan_disabled",
  "unavailable",
  "paused",
]);
export type ChatGptStatus = typeof ChatGptStatus.Type;

export const ChatGptConnection = Schema.Struct({
  email: Schema.NullOr(Schema.String),
  status: ChatGptStatus,
  message: Schema.NullOr(Schema.String),
  limit: Schema.NullOr(
    Schema.Struct({
      message: Schema.String,
      until: Schema.Finite,
    }),
  ),
  models: Schema.Finite,
  connectedAt: Schema.Finite,
});

export const ChatGptState = Schema.Struct({
  signIn: Schema.Literals(["browser", "app"]),
  connection: Schema.NullOr(ChatGptConnection),
});
export type ChatGptState = typeof ChatGptState.Type;

export const ChatGptActivity = Schema.Literals([
  "connect",
  "disconnect",
  "resume",
  "models",
]);
export type ChatGptActivity = typeof ChatGptActivity.Type;

export const SettingsSnapshot = Schema.Struct({
  account: Schema.NullOr(Schema.String),
  origin: Schema.NullOr(Schema.String),
  reader: Schema.NullOr(ReaderIdentity),
  ownerSetup: Schema.NullOr(Schema.String),
  bible: BiblePreferences,
  translations: Schema.Array(BibleTranslation),
  models: ModelCatalogue,
  voices: VoiceCatalogue,
  credentials: Schema.Array(SavedCredential),
  unavailableProviders: Schema.Array(ProviderId),
  chatgpt: Schema.NullOr(ChatGptState),
  countReading: Schema.Boolean,
});

export const RetryableSetting = UiSchema.TaggedEnum({
  BibleEnabled: { enabled: Schema.Boolean },
  BibleScope: { scope: ReadingScope },
  BibleTranslation: { translation: Schema.String },
  Model: { role: ModelRole, model: Schema.NullOr(Schema.String) },
  Voice: { voice: Schema.String },
});

export const ProviderInfoList: ReadonlyArray<{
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

export const providerNames: Readonly<Record<string, string>> = {
  openrouter: "OpenRouter",
  openai: "OpenAI",
  anthropic: "Anthropic",
  chatgpt: "ChatGPT plan",
};

export const scopeOptions: ReadonlyArray<{
  readonly value: typeof ReadingScope.Type;
  readonly label: string;
}> = [
  { value: "articles", label: "Articles only" },
  { value: "mixed", label: "Articles and Bible" },
  { value: "bible", label: "Bible only" },
];

export const Page = Schema.Literals([
  "root",
  "account",
  "reading",
  "services",
  "keys",
  "voices",
  "voice",
  "deviceVoice",
  "device",
  "about",
  "readers",
  "ownerSetup",
  "delete",
  "lyrid",
  "licences",
  "diagnostics",
]);
export type Page = typeof Page.Type;

export const LinkTarget = Schema.Literals([
  "Sources",
  "Downloads",
  "Server",
  "SignIn",
  "Build",
]);

export interface SettingsModel {
  readonly status: AccountStatus | null;
  readonly account: string | null;
  readonly origin: string | null;
  readonly loading: boolean;
  readonly problem: string | null;
  readonly snapshot: typeof SettingsSnapshot.Type | null;
  readonly signingOut: boolean;
  readonly signOutProblem: string | null;
  readonly signedOutNotice: string | null;
  readonly savingSetting: boolean;
  readonly providerDrafts: Readonly<
    Record<typeof ProviderId.Type, Redacted.Redacted<string>>
  >;
  readonly providerBusy: typeof ProviderId.Type | null;
  readonly providerProblem: {
    readonly provider: typeof ProviderId.Type;
    readonly message: string;
  } | null;
  readonly chatgptBusy: ChatGptActivity | null;
  readonly chatgptProblem: string | null;
  readonly chatgptNotice: string | null;
  readonly haptics: boolean;
  readonly sound: boolean;
  readonly feedbackTested: boolean;
  readonly reduceMotion: boolean;
  readonly deviceOnly: boolean;
  readonly marginSuggestions: boolean;
  readonly countReading: boolean;
  readonly deleteDraft: string;
  readonly deleting: boolean;
  readonly deleteProblem: string | null;
  readonly today: string;
}
