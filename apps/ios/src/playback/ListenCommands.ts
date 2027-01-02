import { Native } from "@effect/ui-native";
import { Effect, Layer, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { AccountApi } from "../account/AccountApi";
import {
  ACCOUNT_VOICE_ID,
  accountNarrationRequest,
  prepareAccountNarration,
} from "./AccountNarration";
import { articleParagraphs } from "./ArticleParagraphs";

export { ACCOUNT_VOICE_ID };

export const Playback = Schema.Struct({
  revision: Schema.Finite,
  articleId: Schema.String,
  index: Schema.Finite,
  playing: Schema.Boolean,
  rate: Schema.Finite,
  voice: Schema.String,
  problem: Schema.String,
  preparing: Schema.optionalKey(Schema.Boolean),
  fromAccount: Schema.optionalKey(Schema.Boolean),
  spokenLocation: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  spokenLength: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  progress: Schema.optionalKey(Schema.Finite),
});

export const Voice = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  detail: Schema.String,
});

export const NarratorRequest = UiSchema.TaggedEnum({
  play: {},
  pause: {},
  clear: {},
  seek: { index: Schema.Finite, play: Schema.Boolean },
  rate: { rate: Schema.Finite },
  voice: { voice: Schema.String },
});

export const ListenResult = UiSchema.TaggedEnum({
  Opened: {
    title: Schema.String,
    paragraphs: Schema.Array(Schema.String),
    voices: Schema.Array(Voice),
    playback: Playback,
  },
  OpenFailed: { message: Schema.String },
  Changed: { playback: Playback },
  ControlFailed: {},
});

const Article = Schema.NullOr(
  Schema.Struct({
    article: Schema.NullOr(
      Schema.Struct({
        title: Schema.String,
        author: Schema.optionalKey(Schema.NullOr(Schema.String)),
        content: Schema.optionalKey(Schema.NullOr(Schema.String)),
        contentHtml: Schema.optionalKey(Schema.NullOr(Schema.String)),
      }),
    ),
  }),
);

interface NarratorModule {
  readonly send: (
    request: Readonly<Record<string, unknown>>,
  ) => Promise<unknown>;
  readonly watch: (revision: number) => Promise<unknown>;
  readonly voices: () => Promise<unknown>;
}

function isNarratorModule(value: unknown): value is NarratorModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "send" in value &&
    typeof value.send === "function" &&
    "watch" in value &&
    typeof value.watch === "function" &&
    "voices" in value &&
    typeof value.voices === "function"
  );
}

const unavailable = "Listening is not available on this device.";

const narrator = Effect.gen(function* () {
  const device = yield* Native.Device;
  const native: unknown =
    device.os === "ios" ? device.module("LyridNarrator") : undefined;
  const call = <A>(
    run: (module: NarratorModule) => Promise<unknown>,
    result: Schema.ConstraintDecoder<A>,
  ) =>
    Effect.suspend(() =>
      isNarratorModule(native)
        ? Effect.tryPromise({
            try: () => run(native),
            catch: () => unavailable,
          }).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(result)),
            Effect.mapError(() => unavailable),
          )
        : Effect.fail(unavailable),
    );
  return {
    send: (request: Readonly<Record<string, unknown>>) =>
      call((module) => module.send(request), Playback),
    watch: (revision: number) =>
      call((module) => module.watch(revision), Playback),
    voices: call((module) => module.voices(), Schema.Array(Voice)),
  };
});

export const clearNarrator = Effect.flatMap(narrator, (speech) =>
  speech.send({ action: "clear" }),
).pipe(Effect.ignore);

export class OpenListening extends Command.Service<OpenListening>()(
  "Listen.open",
  {
    args: { articleId: Schema.String },
    success: Schema.Union([
      ListenResult.cases.Opened,
      ListenResult.cases.OpenFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AccountApi;
      const speech = yield* narrator;
      return ({ articleId }) =>
        Effect.gen(function* () {
          const found = yield* api.query(
            "readerBootstrap:get",
            { articleId },
            Article,
          );
          const article = found?.article;
          const paragraphs = articleParagraphs(
            article?.content ?? "",
            article?.contentHtml ?? "",
          );
          const title = article?.title ?? "";
          const account = yield* prepareAccountNarration(api);
          const playback = yield* speech.send({
            action: "load",
            articleId,
            title,
            source: article?.author ?? "",
            paragraphs,
            ...(account === null
              ? {}
              : { account: accountNarrationRequest(account) }),
          });
          const voices = yield* speech.voices;
          const listed =
            account === null ||
            voices.some((voice) => voice.id === ACCOUNT_VOICE_ID)
              ? voices
              : [...voices, account.entry];
          return ListenResult.Opened({
            title,
            paragraphs,
            voices: listed,
            playback,
          });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(
              ListenResult.OpenFailed({
                message:
                  typeof error === "object" ? error.message : unavailable,
              }),
            ),
          ),
        );
    }),
  );
}

export class ControlNarrator extends Command.Service<ControlNarrator>()(
  "Listen.control",
  {
    args: { request: NarratorRequest },
    success: Schema.Union([
      ListenResult.cases.Changed,
      ListenResult.cases.ControlFailed,
    ]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(narrator, (speech) => ({ request }) => {
      const { _tag, ...values } = request;
      return speech.send({ action: _tag, ...values }).pipe(
        Effect.match({
          onSuccess: (playback) => ListenResult.Changed({ playback }),
          onFailure: () => ListenResult.ControlFailed(),
        }),
      );
    }),
  );
}

export class WatchNarrator extends Command.Service<WatchNarrator>()(
  "Listen.watch",
  {
    args: { revision: Schema.Finite },
    success: Schema.Union([
      ListenResult.cases.Changed,
      ListenResult.cases.ControlFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      narrator,
      (speech) =>
        ({ revision }) =>
          speech.watch(revision).pipe(
            Effect.match({
              onSuccess: (playback) => ListenResult.Changed({ playback }),
              onFailure: () => ListenResult.ControlFailed(),
            }),
          ),
    ),
  );
}

export const ListenCommandsLive = Layer.mergeAll(
  OpenListening.layer,
  ControlNarrator.layer,
  WatchNarrator.layer,
);
