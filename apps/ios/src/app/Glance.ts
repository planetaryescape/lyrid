import { Native } from "@effect/ui-native";
import { Effect, Option, Schema } from "effect";
import { Command } from "effect/ui";
import type { LoadedArticle } from "../features/article/ArticleData";
import { textBlocks } from "../features/article/ArticlePlace";
import { countWords } from "../features/article/reading/ReadingTimeCore";

const MODULE = "LyridGlance";

export const GlancePiece = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  source: Schema.String,
  minutes: Schema.Finite,
  progress: Schema.Finite,
});
export type GlancePiece = typeof GlancePiece.Type;

export const Glance = Schema.Struct({
  current: Schema.NullOr(GlancePiece),
});
export type Glance = typeof Glance.Type;

const clip = (value: string, length: number) =>
  Array.from(value).slice(0, length).join("");

export function glanceFromArticle(
  articleId: string,
  article: LoadedArticle,
  line: number,
): Glance {
  const blocks = textBlocks(article);
  if (blocks.length === 0) return { current: null };
  const position = Math.max(0, Math.floor(line));
  const share = position > 0 ? Math.min(1, position / blocks.length) : 0;
  const progress = Math.round(share * 50) / 50;
  const remaining = blocks
    .filter((block) => block.index >= position)
    .reduce((sum, block) => sum + countWords(block.text), 0);
  const minutes = Math.max(1, Math.ceil(remaining / 210));
  const source = (article.source ?? article.author ?? "").trim();
  return {
    current: {
      id: articleId,
      title: clip(article.title.trim() || "Untitled", 160),
      source: clip(source === "" ? "Your account" : source, 80),
      minutes,
      progress,
    },
  };
}

export function encodeGlance(glance: Glance) {
  return JSON.stringify(glance);
}

interface NativeGlanceModule {
  readonly readGlance: () => Promise<unknown>;
  readonly writeGlance: (json: string) => Promise<unknown>;
  readonly refreshWidgets: () => Promise<unknown>;
}

function isNativeGlanceModule(value: unknown): value is NativeGlanceModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "readGlance" in value &&
    typeof value.readGlance === "function" &&
    "writeGlance" in value &&
    typeof value.writeGlance === "function" &&
    "refreshWidgets" in value &&
    typeof value.refreshWidgets === "function"
  );
}

function bridgeFor(device: Native.Device) {
  if (device.os !== "ios") return undefined;
  const found: unknown = device.module(MODULE);
  return isNativeGlanceModule(found) ? found : undefined;
}

const ReadReply = Schema.NullOr(Schema.String);
const decodeRead = Schema.decodeUnknownOption(ReadReply);

export const readGlance = (device: Native.Device) =>
  Effect.gen(function* () {
    const bridge = bridgeFor(device);
    if (bridge === undefined) return null;
    const raw: unknown = yield* Effect.tryPromise({
      try: () => bridge.readGlance(),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));
    const decoded = decodeRead(raw);
    return Option.getOrElse(decoded, () => null);
  });

export const writeGlance = (device: Native.Device, glance: Glance) =>
  Effect.gen(function* () {
    const bridge = bridgeFor(device);
    if (bridge === undefined) return;
    yield* Effect.tryPromise({
      try: () => bridge.writeGlance(encodeGlance(glance)),
      catch: () => null,
    }).pipe(Effect.ignore);
  });

export const refreshWidgets = (device: Native.Device) =>
  Effect.gen(function* () {
    const bridge = bridgeFor(device);
    if (bridge === undefined) return;
    yield* Effect.tryPromise({
      try: () => bridge.refreshWidgets(),
      catch: () => null,
    }).pipe(Effect.ignore);
  });

export const publishGlance = (glance: Glance) =>
  Native.Device.use((device) =>
    Effect.gen(function* () {
      const existing = yield* readGlance(device);
      if (existing === encodeGlance(glance)) return;
      yield* writeGlance(device, glance);
      yield* refreshWidgets(device);
    }).pipe(Effect.ignore),
  );

export const PublishGlance = Command.make(
  "App.publishGlance",
  { args: Glance, mode: "queue" },
  (glance) => publishGlance(glance),
);
