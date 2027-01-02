import { Native } from "@effect/ui-native";
import {
  Context,
  Effect,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
  Semaphore,
} from "effect";
import { AccountApi } from "../account/AccountApi";
import { AccountSessionHost } from "../app/AccountSessionHost";
import { SessionHandle } from "../auth/AuthModels";
import { DeviceOwnerAuthentication } from "../auth/AuthSession";
import { OfflineReaderStore } from "../auth/NativeOfflineReaderStore";
import { SelectedServerStore } from "../discovery/NativeSelectedServerStore";
import {
  DEFAULT_SERVER_ORIGIN,
  ServerOrigin,
  sessionContainerKey,
} from "../discovery/ServerOrigin";
import { articleBlocks } from "../features/article/ArticleContent";
import { Bootstrap, uuid } from "../features/article/ArticleSource";
import type { ReaderId } from "../identity/ReaderModels";
import { LocalAccountKey, localAccountKey } from "../library/AccountKey";
import {
  type AccountCopy,
  ReadingLibrary,
  type StoredAccountCopy,
} from "../library/ReadingLibrary";
import { StoryId } from "../story/SwiftPrimitives";
import { isFunction } from "../isFunction";

export class DownloadError extends Schema.TaggedError<
  DownloadError,
  { readonly brand: unique symbol }
>()("Downloads.Error", { message: Schema.String }) {}

export const DownloadedArticle = Schema.Struct({
  articleId: Schema.String,
  title: Schema.String,
  author: Schema.NullOr(Schema.String),
});
export type DownloadedArticle = typeof DownloadedArticle.Type;

export interface ListedArticle extends DownloadedArticle {
  readonly parts: ReadonlyArray<{
    readonly unitIndex: number | null;
    readonly copy: StoredAccountCopy;
  }>;
  readonly unsent: boolean;
}

export type DownloadListing =
  | { readonly _tag: "Ready"; readonly items: ReadonlyArray<ListedArticle> }
  | { readonly _tag: "Locked" }
  | { readonly _tag: "NoAccount" };

export const DownloadShelf = Schema.Union([
  Schema.TaggedStruct("Ready", { items: Schema.Array(DownloadedArticle) }),
  Schema.TaggedStruct("Locked", {}),
  Schema.TaggedStruct("NoAccount", {}),
]);
export type DownloadShelf = typeof DownloadShelf.Type;

export type DownloadedRead =
  | {
      readonly _tag: "Copy";
      readonly copy: StoredAccountCopy;
      readonly unitIndex: number | null;
      readonly unitCount: number;
    }
  | { readonly _tag: "Locked" }
  | { readonly _tag: "None" };

export interface DraftPlace {
  readonly articleId: string;
  readonly unitIndex: number | null;
  readonly paragraphIndex: number;
}

export class Downloads extends Context.Service<
  Downloads,
  {
    readonly shelf: Effect.Effect<DownloadShelf, DownloadError>;
    readonly listing: Effect.Effect<DownloadListing, DownloadError>;
    /** The signed-in or saved reader's local key. */
    readonly owner: Effect.Effect<
      Option.Option<LocalAccountKey>,
      DownloadError
    >;
    /** Records a deleted account so `forget` is retried at the next launch. */
    readonly markDeleted: (key: LocalAccountKey) => Effect.Effect<void>;
    /** Removes one account's downloads, unsent notes and saved reader. */
    readonly forget: (
      key: LocalAccountKey,
    ) => Effect.Effect<void, DownloadError>;
    readonly unlock: Effect.Effect<void, DownloadError>;
    readonly read: (
      articleId: string,
      unitIndex: number | null,
    ) => Effect.Effect<DownloadedRead, DownloadError>;
    readonly keep: (articleId: string) => Effect.Effect<void, DownloadError>;
    /** `deleted` also drops unsent notes, for an article gone from the account. */
    readonly remove: (
      articleId: string,
      deleted?: boolean,
    ) => Effect.Effect<void, DownloadError>;
    /** Unsent notes by `${unit}:${paragraph}`, empty while downloads are locked. */
    readonly drafts: (
      articleId: string,
    ) => Effect.Effect<
      Record<string, { words: string; clientKey: string }>,
      DownloadError
    >;
    readonly keepDraft: (
      place: DraftPlace,
      words: string,
      clientKey?: string,
    ) => Effect.Effect<void, DownloadError>;
  }
>()("@lyrid/ios/Downloads") {}

interface Identity {
  readonly key: LocalAccountKey;
  readonly signedInEpoch: number | null;
}

const storageFailed = new DownloadError({
  message: "Could not use the storage on this device. Try again.",
});
const signInFirst = new DownloadError({
  message: "Connect to your server and sign in first.",
});
const noText = new DownloadError({
  message: "There is no readable text to download.",
});
const unlockFailed = new DownloadError({
  message: "Your downloads are still locked.",
});
const interrupted = new DownloadError({
  message: "Your account changed. Nothing was downloaded.",
});

const decodeOrigin = Schema.decodeUnknownOption(ServerOrigin);

const DELETED = "lyridDeletedAccounts";
const isSettings = Schema.is(
  Schema.Struct({ getConstants: Schema.Unknown, setValues: Schema.Unknown }),
);
const decodeDeleted = Schema.decodeUnknownOption(
  Schema.Struct({
    settings: Schema.Struct({ [DELETED]: Schema.Array(LocalAccountKey) }),
  }),
);

const remoteId = (articleId: string, unitIndex: number | null) =>
  unitIndex === null ? articleId : `${articleId}?unit=${unitIndex}`;

function splitRemoteId(value: string) {
  const [articleId = value, unit] = value.split("?unit=");
  return { articleId, unitIndex: unit === undefined ? null : Number(unit) };
}

const newStoryId = () => StoryId.make(uuid().toUpperCase());

export const DownloadsLive = Layer.effect(
  Downloads,
  Effect.gen(function* () {
    const api = yield* AccountApi;
    const library = yield* ReadingLibrary;
    const host = yield* AccountSessionHost;
    const servers = yield* SelectedServerStore;
    const readers = yield* OfflineReaderStore;
    const owner = yield* DeviceOwnerAuthentication;
    const unlocked = yield* Ref.make<LocalAccountKey | null>(null);
    const active = yield* Ref.make<LocalAccountKey | null>(null);
    const lock = yield* Semaphore.make(1);
    const found: unknown = (yield* Native.Device).module("SettingsManager");
    const settings = isSettings(found) ? found : undefined;
    const deleted = yield* Ref.make(
      Option.match(
        decodeDeleted(
          isFunction(settings?.getConstants)
            ? settings.getConstants()
            : undefined,
        ),
        {
          onNone: (): ReadonlyArray<LocalAccountKey> => [],
          onSome: (stored) => stored.settings[DELETED],
        },
      ),
    );
    const saveDeleted = (
      change: (
        keys: ReadonlyArray<LocalAccountKey>,
      ) => ReadonlyArray<LocalAccountKey>,
    ) =>
      Ref.updateAndGet(deleted, change).pipe(
        Effect.map((keys) => {
          if (isFunction(settings?.setValues))
            settings.setValues({ [DELETED]: keys });
        }),
      );

    const keyFor = (
      origin: ServerOrigin,
      readerId: ReaderId,
      signedInEpoch: number | null,
    ) =>
      Effect.fromResult(localAccountKey(origin, readerId)).pipe(
        Effect.map((key) => Option.some<Identity>({ key, signedInEpoch })),
        Effect.mapError(() => storageFailed),
      );

    const saved = (origin: ServerOrigin) =>
      readers
        .readOfflineReader(SessionHandle.make(sessionContainerKey(origin)))
        .pipe(
          Effect.mapError(() => storageFailed),
          Effect.flatMap((reader) =>
            Option.isNone(reader)
              ? Effect.succeed(Option.none<Identity>())
              : keyFor(origin, reader.value.readerId, null),
          ),
        );

    const identity = Effect.gen(function* () {
      const binding = yield* host.currentBinding;
      if (Option.isNone(binding)) {
        const stored = yield* servers.read.pipe(
          Effect.mapError(() => storageFailed),
        );
        const origin = Option.flatMap(stored, decodeOrigin);
        return Option.isNone(origin)
          ? Option.none<Identity>()
          : yield* saved(origin.value);
      }
      const origin = Redacted.value(binding.value.serverOrigin);
      const session = yield* host
        .sessionFor(binding.value.id)
        .pipe(Effect.mapError(() => interrupted));
      const state = yield* session.currentState;
      if (state._tag === "Authenticated" || state._tag === "RenewalNeeded") {
        return yield* keyFor(origin, state.scope.readerId, state.scope.epoch);
      }
      if (state._tag === "SignedOut" && state.reason !== "initial") {
        return Option.none<Identity>();
      }
      return yield* saved(origin);
    });

    const access = Effect.gen(function* () {
      const current = yield* identity;
      if (Option.isNone(current)) return { _tag: "NoAccount" as const };
      const { key, signedInEpoch } = current.value;
      return signedInEpoch !== null || (yield* Ref.get(unlocked)) === key
        ? { _tag: "Open" as const, key }
        : { _tag: "Locked" as const };
    });

    const inAccount = <A, E>(key: LocalAccountKey, use: Effect.Effect<A, E>) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          if ((yield* Ref.get(active)) !== key) {
            yield* library.activate(key);
            yield* Ref.set(active, key);
          }
          return yield* use.pipe(Effect.mapError(() => storageFailed));
        }),
      );

    const copies = (key: LocalAccountKey) =>
      inAccount(key, library.accountCopies(key));

    const fetchCopies = Effect.fnUntraced(function* (articleId: string) {
      const load = (unitIndex: number | undefined) =>
        api
          .query("readerBootstrap:get", { articleId, unitIndex }, Bootstrap)
          .pipe(
            Effect.mapError(({ message }) => new DownloadError({ message })),
          );
      const first = yield* load(undefined);
      if (!first?.article) {
        return yield* new DownloadError({ message: "This article is gone." });
      }
      const count = first.isBook ? (first.article.bookUnitCount ?? 0) : 0;
      const sources = first.isBook
        ? yield* Effect.forEach(
            Array.from({ length: count }, (_, unit) => unit),
            (unit) => load(unit),
            { concurrency: 3 },
          )
        : [first];
      const found: Array<AccountCopy> = [];
      for (const [unit, source] of sources.entries()) {
        const article = source?.article;
        if (!article) {
          return yield* new DownloadError({
            message: "Part of this book did not download. Try again.",
          });
        }
        const text = articleBlocks(
          article.contentHtml ?? undefined,
          article.content ?? undefined,
          article.url ?? "",
        ).flatMap((block) => (block.kind === "text" ? [block] : []));
        found.push({
          id: newStoryId(),
          remoteID: remoteId(articleId, first.isBook ? unit : null),
          title: article.title || "Untitled",
          ...(article.author ? { author: article.author } : {}),
          ...(source?.unitTitle ? { unitTitle: source.unitTitle } : {}),
          paragraphs: text.map((block) => block.text),
          looks: Object.fromEntries(
            text.map((block, at) => [String(at), block.look]),
          ),
        });
      }
      return found.some((copy) => copy.paragraphs.length > 0)
        ? found
        : yield* noText;
    });

    const forget = (key: LocalAccountKey) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          yield* library
            .forgetAccount(key)
            .pipe(Effect.mapError(() => storageFailed));
          const origin = key.includes("|")
            ? decodeOrigin(key.slice(0, key.indexOf("|")))
            : decodeOrigin(DEFAULT_SERVER_ORIGIN);
          if (
            Option.isSome(origin) &&
            Option.exists(
              yield* saved(origin.value),
              (held) => held.key === key,
            )
          ) {
            yield* readers
              .clearOfflineReader(
                SessionHandle.make(sessionContainerKey(origin.value)),
              )
              .pipe(Effect.mapError(() => storageFailed));
          }
          yield* Ref.update(unlocked, (open) => (open === key ? null : open));
          yield* saveDeleted((keys) => keys.filter((item) => item !== key));
        }),
      );

    yield* Effect.forEach(yield* Ref.get(deleted), (key) =>
      Effect.ignore(forget(key)),
    ).pipe(Effect.forkScoped);

    const listing = Effect.gen(function* () {
      const open = yield* access;
      if (open._tag !== "Open") return open;
      const held = new Map<string, Array<StoredAccountCopy>>();
      for (const copy of yield* copies(open.key)) {
        const { articleId } = splitRemoteId(copy.remoteID);
        held.set(articleId, [...(held.get(articleId) ?? []), copy]);
      }
      return {
        _tag: "Ready" as const,
        items: [...held].map(([articleId, all]): ListedArticle => {
          const parts = all
            .filter((copy) => copy.title !== "")
            .map((copy) => ({
              unitIndex: splitRemoteId(copy.remoteID).unitIndex,
              copy,
            }))
            .sort((a, b) => (a.unitIndex ?? 0) - (b.unitIndex ?? 0));
          return {
            articleId,
            title: parts[0]?.copy.title ?? "",
            author: parts[0]?.copy.author ?? null,
            parts,
            unsent: all.some((copy) =>
              Object.values(copy.notes).some((words) => words.trim() !== ""),
            ),
          };
        }),
      };
    });

    return Downloads.of({
      owner: Effect.map(
        identity,
        Option.map(({ key }) => key),
      ),

      markDeleted: (key) =>
        saveDeleted((keys) => [...keys.filter((item) => item !== key), key]),

      forget,

      listing,

      shelf: Effect.map(listing, (found) =>
        found._tag === "Ready"
          ? {
              _tag: found._tag,
              items: found.items
                .filter((item) => item.parts.length > 0)
                .map(({ articleId, title, author }) => ({
                  articleId,
                  title,
                  author,
                })),
            }
          : found,
      ),

      unlock: Effect.gen(function* () {
        const before = yield* identity;
        if (Option.isNone(before)) return yield* signInFirst;
        const approved = yield* owner
          .evaluatePolicy({
            policy: "deviceOwnerAuthentication",
            localizedReason: "Read your account downloads offline",
          })
          .pipe(Effect.mapError(() => unlockFailed));
        const after = yield* identity;
        if (
          !approved ||
          Option.isNone(after) ||
          after.value.key !== before.value.key
        ) {
          return yield* unlockFailed;
        }
        yield* Ref.set(unlocked, after.value.key);
      }),

      read: Effect.fnUntraced(function* (articleId, unitIndex) {
        const open = yield* access;
        if (open._tag === "NoAccount") return { _tag: "None" as const };
        if (open._tag === "Locked") return open;
        const parts = (yield* copies(open.key))
          .filter(
            (copy) =>
              copy.title !== "" &&
              splitRemoteId(copy.remoteID).articleId === articleId,
          )
          .map((copy) => ({ copy, ...splitRemoteId(copy.remoteID) }))
          .sort((a, b) => (a.unitIndex ?? 0) - (b.unitIndex ?? 0));
        const part =
          parts.find((entry) => entry.unitIndex === unitIndex) ?? parts[0];
        return part === undefined
          ? { _tag: "None" as const }
          : {
              _tag: "Copy" as const,
              copy: part.copy,
              unitIndex: part.unitIndex,
              unitCount: parts.length,
            };
      }),

      keep: Effect.fnUntraced(function* (articleId) {
        const before = yield* identity;
        if (Option.isNone(before) || before.value.signedInEpoch === null) {
          return yield* signInFirst;
        }
        const found = yield* fetchCopies(articleId);
        const after = yield* identity;
        if (
          Option.isNone(after) ||
          after.value.key !== before.value.key ||
          after.value.signedInEpoch !== before.value.signedInEpoch
        ) {
          return yield* interrupted;
        }
        const { key } = after.value;
        yield* inAccount(key, library.keepAccountCopies(key, articleId, found));
      }),

      remove: Effect.fnUntraced(function* (articleId, deleted) {
        const open = yield* access;
        if (open._tag !== "Open") return yield* unlockFailed;
        if (deleted === true) {
          for (const copy of yield* copies(open.key)) {
            if (splitRemoteId(copy.remoteID).articleId !== articleId) continue;
            for (const paragraph of Object.keys(copy.notes)) {
              yield* inAccount(
                open.key,
                library.keepAccountDraft(open.key, {
                  id: newStoryId(),
                  remoteID: copy.remoteID,
                  paragraphIndex: Number(paragraph),
                  words: "",
                  clientKey: "",
                }),
              );
            }
          }
        }
        yield* inAccount(
          open.key,
          library.keepAccountCopies(open.key, articleId, []),
        );
      }),

      drafts: Effect.fnUntraced(function* (articleId) {
        const open = yield* access;
        const drafts: Record<string, { words: string; clientKey: string }> = {};
        if (open._tag !== "Open") return drafts;
        for (const copy of yield* copies(open.key)) {
          const part = splitRemoteId(copy.remoteID);
          if (part.articleId !== articleId) continue;
          for (const [paragraph, words] of Object.entries(copy.notes)) {
            drafts[`${part.unitIndex ?? 0}:${paragraph}`] = {
              words,
              clientKey: copy.noteKeys?.[Number(paragraph)] ?? "",
            };
          }
        }
        return drafts;
      }),

      keepDraft: Effect.fnUntraced(function* (place, words, clientKey = "") {
        const current = yield* identity;
        if (Option.isNone(current)) return yield* signInFirst;
        const { key } = current.value;
        yield* inAccount(
          key,
          library.keepAccountDraft(key, {
            id: newStoryId(),
            remoteID: remoteId(place.articleId, place.unitIndex),
            paragraphIndex: place.paragraphIndex,
            words,
            clientKey,
          }),
        );
      }),
    });
  }),
);
