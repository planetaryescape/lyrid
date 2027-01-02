import { AccountApi } from "../account/AccountApi";
import { AccountSessionHost } from "../app/AccountSessionHost";
import { Effect, Option, Redacted, Schema } from "effect";

export const ACCOUNT_VOICE_ID = "account";

const SpeechVoice = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  character: Schema.optionalKey(Schema.String),
  provider: Schema.optionalKey(Schema.String),
  available: Schema.optionalKey(Schema.Boolean),
  centsPerHour: Schema.optionalKey(Schema.Finite),
});

const SpeechVoiceCatalogue = Schema.Struct({
  selected: Schema.String,
  voices: Schema.Array(SpeechVoice),
});

export interface AccountNarrationSetup {
  readonly account: string;
  readonly convexUrl: string;
  readonly entry: {
    readonly id: string;
    readonly name: string;
    readonly detail: string;
  };
  readonly owner: string;
  readonly token: string;
  readonly voiceId: string;
}

export const prepareAccountNarration = (api: typeof AccountApi.Service) =>
  Effect.gen(function* () {
    const account = yield* api.account.pipe(
      Effect.orElseSucceed(() => null),
    );
    if (account === null) return null;
    const host = yield* Effect.serviceOption(AccountSessionHost);
    if (Option.isNone(host)) return null;
    const binding = yield* host.value.currentBinding.pipe(
      Effect.orElseSucceed(() => Option.none()),
    );
    if (Option.isNone(binding)) return null;
    const session = yield* host.value
      .sessionFor(binding.value.id)
      .pipe(Effect.option);
    if (Option.isNone(session)) return null;
    const credential = yield* session.value
      .acquireToken()
      .pipe(Effect.option);
    if (Option.isNone(credential)) return null;
    const state = yield* session.value.currentState.pipe(Effect.option);
    if (Option.isNone(state)) return null;
    const catalogue = yield* api
      .query("userSettings:getSpeechVoice", {}, SpeechVoiceCatalogue)
      .pipe(Effect.option);
    if (Option.isNone(catalogue)) return null;
    const selected = catalogue.value.voices.find(
      (voice) => voice.id === catalogue.value.selected,
    );
    if (catalogue.value.selected === "" || selected?.available === false) {
      return null;
    }
    const after = yield* api.account.pipe(Effect.orElseSucceed(() => null));
    if (after !== account) return null;
    const voiceName = selected?.name ?? "Account voice";
    const detail = selected?.provider
      ? `${selected.provider} · Account voice`
      : "Account voice";
    return {
      account,
      owner: account,
      convexUrl: state.value.server.convexUrl,
      token: Redacted.value(credential.value.token),
      voiceId: catalogue.value.selected,
      entry: { id: ACCOUNT_VOICE_ID, name: voiceName, detail },
    } satisfies AccountNarrationSetup;
  }).pipe(Effect.orElseSucceed(() => null));

export const accountNarrationRequest = (setup: AccountNarrationSetup) => ({
  owner: setup.owner,
  convexUrl: setup.convexUrl,
  token: setup.token,
  voiceId: setup.voiceId,
});
