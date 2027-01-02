import { Native } from "@effect/ui-native";
import { AppState } from "@effect/ui-native/kit";
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Queue,
  Redacted,
  Ref,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import { AccountApi, AccountApiError } from "../account/AccountApi";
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
import { uuid } from "../features/article/ArticleSource";
import type { ReaderId } from "../identity/ReaderModels";
import { LocalAccountKey, localAccountKey } from "../library/AccountKey";
import {
  type AccountCopy,
  ReadingLibrary,
  type StoredAccountCopy,
} from "../library/ReadingLibrary";
import { isFunction } from "../isFunction";
import { StoryId } from "../story/SwiftPrimitives";
import {
  activity,
  AUTO_EVERY_MS,
  belongsTo,
  complete,
  CONCURRENCY,
  decodeRecord,
  DownloadBookReply,
  DownloadBootstrap,
  DownloadPage,
  type DownloadRecord,
  DownloadStatus,
  emptyRecord,
  fresh,
  isLicensedBible,
  MANIFEST_PAGE,
  remoteId,
  sortEntries,
  splitRemoteId,
  summary,
  waitAfterStrikes,
  type DownloadEntry,
  type DownloadStamp,
} from "./DownloadPolicy";

export { DownloadStatus } from "./DownloadPolicy";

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
    readonly status: Effect.Effect<DownloadStatus, DownloadError>;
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
    readonly clear: Effect.Effect<void>;
    readonly turn: (on: boolean) => Effect.Effect<void>;
    readonly sync: (manual?: boolean) => Effect.Effect<void>;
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

interface OwnerState {
  readonly owner: LocalAccountKey | null;
  readonly record: DownloadRecord;
  readonly problem: string | null;
  readonly nextAt: number | null;
  readonly strikes: number;
  readonly online: boolean;
  readonly syncing: boolean;
  readonly pass: number;
}

class GoneFailure extends Schema.TaggedError<
  GoneFailure,
  { readonly brand: unique symbol }
>()("Downloads.Gone", {}) {}
class StoppedFailure extends Schema.TaggedError<
  StoppedFailure,
  { readonly brand: unique symbol }
>()("Downloads.Stopped", {}) {}

const isGone = (error: unknown): error is GoneFailure =>
  error instanceof GoneFailure;
const isStopped = (error: unknown): error is StoppedFailure =>
  error instanceof StoppedFailure;
const isStorageFailure = (error: unknown) =>
  error instanceof DownloadError && error.message === storageFailed.message;
const isOfflineFailure = (error: unknown) =>
  error instanceof AccountApiError && error.reason === "offline";
const haltsRun = (error: unknown) =>
  isStorageFailure(error) ||
  (error instanceof AccountApiError &&
    (error.reason === "signed_out" || error.reason === "offline"));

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
const releaseFailed = "Couldn’t remove the copies from this device. Try again.";
const passFailed =
  "Your library didn’t finish downloading. Lyrid tries again soon.";

const decodeOrigin = Schema.decodeUnknownOption(ServerOrigin);

const DELETED = "lyridDeletedAccounts";
const SWITCH = "offlineDownloads";
const isSettings = Schema.is(
  Schema.Struct({ getConstants: Schema.Unknown, setValues: Schema.Unknown }),
);
const decodeSettings = Schema.decodeUnknownOption(
  Schema.Struct({
    settings: Schema.Record(Schema.String, Schema.Unknown),
  }),
);
const decodeDeleted = Schema.decodeUnknownOption(Schema.Array(LocalAccountKey));

const newStoryId = () => StoryId.make(uuid().toUpperCase());

const recordKey = (owner: LocalAccountKey) => `offlineLibrary-${owner}`;

export const DownloadsLive = Layer.effect(
  Downloads,
  Effect.gen(function* () {
    const api = yield* AccountApi;
    const library = yield* ReadingLibrary;
    const host = yield* AccountSessionHost;
    const servers = yield* SelectedServerStore;
    const readers = yield* OfflineReaderStore;
    const ownerAuth = yield* DeviceOwnerAuthentication;
    const unlocked = yield* Ref.make<LocalAccountKey | null>(null);
    const active = yield* Ref.make<LocalAccountKey | null>(null);
    const lock = yield* Semaphore.make(1);
    const found: unknown = (yield* Native.Device).module("SettingsManager");
    const settings = isSettings(found) ? found : undefined;

    const rawSettings = (): Readonly<Record<string, unknown>> => {
      if (!isFunction(settings?.getConstants)) return {};
      const decoded = decodeSettings(settings.getConstants());
      return Option.isSome(decoded) ? decoded.value.settings : {};
    };
    const readSetting = (key: string): unknown => rawSettings()[key];
    const writeSetting = (key: string, value: unknown) => {
      if (isFunction(settings?.setValues)) settings.setValues({ [key]: value });
    };
    const persistRecord = (owner: LocalAccountKey, record: DownloadRecord) => {
      writeSetting(recordKey(owner), JSON.stringify(record));
    };
    const readEnabled = () => {
      const raw = readSetting(SWITCH);
      return raw === false || raw === "false" ? false : true;
    };
    const enabled = yield* Ref.make(readEnabled());
    const deleted = yield* Ref.make(
      Option.getOrElse(decodeDeleted(readSetting(DELETED)), () => []),
    );
    const saveDeleted = (
      change: (
        keys: ReadonlyArray<LocalAccountKey>,
      ) => ReadonlyArray<LocalAccountKey>,
    ) =>
      Ref.updateAndGet(deleted, change).pipe(
        Effect.map((keys) => {
          writeSetting(DELETED, keys);
        }),
      );

    const wake = yield* Queue.unbounded<void>();
    const wakeDaemon = () => {
      Queue.offerUnsafe(wake, undefined);
    };

    const stateRef = yield* Ref.make<OwnerState>({
      owner: null,
      record: emptyRecord(),
      problem: null,
      nextAt: null,
      strikes: 0,
      online: true,
      syncing: false,
      pass: 0,
    });

    const loadOwner = (owner: LocalAccountKey | null) =>
      Ref.modify(stateRef, (state) => {
        if (state.owner === owner) return [undefined, state] as const;
        const record =
          owner === null
            ? emptyRecord()
            : decodeRecord(readSetting(recordKey(owner)));
        return [
          undefined,
          {
            owner,
            record,
            problem: null,
            nextAt: null,
            strikes: 0,
            online: true,
            syncing: false,
            pass: state.pass + 1,
          },
        ] as const;
      });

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

    const mapApiError = (error: unknown) => {
      if (error instanceof AccountApiError) {
        return new DownloadError({ message: error.message });
      }
      if (error instanceof DownloadError) return error;
      return new DownloadError({ message: passFailed });
    };

    const copyFrom = (
      articleId: string,
      unitIndex: number | null,
      article: {
        readonly title: string;
        readonly author?: string | null;
        readonly content?: string | null;
        readonly contentHtml?: string | null;
        readonly url?: string | null;
      },
      unitTitle: string | null,
    ): AccountCopy => {
      const text = articleBlocks(
        article.contentHtml ?? undefined,
        article.content ?? undefined,
        article.url ?? "",
      ).flatMap((block) => (block.kind === "text" ? [block] : []));
      return {
        id: newStoryId(),
        remoteID: remoteId(articleId, unitIndex),
        title: article.title || "Untitled",
        ...(article.author ? { author: article.author } : {}),
        ...(unitTitle ? { unitTitle } : {}),
        paragraphs: text.map((block) => block.text),
        looks: Object.fromEntries(
          text.map((block, at) => [String(at), block.look]),
        ),
      };
    };

    const fetchCopies = Effect.fnUntraced(function* (articleId: string) {
      const load = (unitIndex: number | undefined) =>
        api
          .query(
            "readerBootstrap:get",
            { articleId, unitIndex },
            DownloadBootstrap,
          )
          .pipe(Effect.mapError(mapApiError));
      const first = yield* load(undefined);
      if (!first?.article) {
        return yield* new DownloadError({ message: "This article is gone." });
      }
      const count = first.isBook ? (first.article.bookUnitCount ?? 0) : 0;
      const sources = first.isBook
        ? yield* Effect.forEach(
            Array.from({ length: count }, (_, unit) => unit),
            (unit) => load(unit),
            { concurrency: CONCURRENCY },
          )
        : [first];
      const held: Array<AccountCopy> = [];
      for (const [unit, source] of sources.entries()) {
        const article = source?.article;
        if (!article) {
          return yield* new DownloadError({
            message: "Part of this book did not download. Try again.",
          });
        }
        held.push(
          copyFrom(
            articleId,
            first.isBook ? unit : null,
            article,
            source?.unitTitle ?? null,
          ),
        );
      }
      return held.some((copy) => copy.paragraphs.length > 0)
        ? held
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
          writeSetting(recordKey(key), null);
          yield* Ref.modify(stateRef, (state) =>
            state.owner === key
              ? ([
                  undefined,
                  {
                    ...state,
                    record: emptyRecord(),
                    problem: null,
                    nextAt: null,
                    strikes: 0,
                    syncing: false,
                    pass: state.pass + 1,
                  },
                ] as const)
              : ([undefined, state] as const),
          );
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

    const canRelease = (copy: StoredAccountCopy) =>
      copy.title !== "" &&
      !Object.values(copy.notes).some((words) => words.trim() !== "");

    const releaseMatching = (
      owner: LocalAccountKey,
      chosen: (copy: StoredAccountCopy) => boolean,
    ) =>
      inAccount(
        owner,
        Effect.gen(function* () {
          const all = yield* library.accountCopies(owner);
          const groups = new Map<string, Array<StoredAccountCopy>>();
          for (const copy of all) {
            const articleId = splitRemoteId(copy.remoteID).articleId;
            groups.set(articleId, [...(groups.get(articleId) ?? []), copy]);
          }
          const released = new Set<string>();
          for (const [articleId, group] of groups) {
            const keep = group.filter(
              (copy) => copy.title === "" || !chosen(copy) || !canRelease(copy),
            );
            if (keep.length === group.length) continue;
            for (const copy of group) {
              if (!keep.includes(copy)) released.add(copy.remoteID);
            }
            yield* library.keepAccountCopies(owner, articleId, keep);
          }
          return released;
        }),
      );

    const fetchManifest = Effect.fnUntraced(function* () {
      const entries: Array<DownloadEntry> = [];
      const seen = new Set<string>();
      let cursor: string | null = null;
      while (true) {
        const page: typeof DownloadPage.Type = yield* api.query(
          "offlineSync:manifest",
          { paginationOpts: { numItems: MANIFEST_PAGE, cursor } },
          DownloadPage,
        );
        for (const entry of page.page) {
          if (seen.has(entry._id)) continue;
          seen.add(entry._id);
          entries.push(entry);
        }
        const next: string | null =
          page.isDone || page.continueCursor === ""
            ? null
            : page.continueCursor;
        if (next !== null && next === cursor) {
          return yield* new DownloadError({ message: passFailed });
        }
        if (next === null) break;
        cursor = next;
      }
      return entries;
    });

    const runPass = (identityValue: Identity) =>
      Effect.gen(function* () {
        const { key: owner, signedInEpoch } = identityValue;
        const token = yield* Ref.modify(stateRef, (state) => {
          if (state.owner !== owner || state.syncing) {
            return [null, state] as const;
          }
          const pass = state.pass + 1;
          const record = Object.assign({}, state.record, { unfinished: true });
          persistRecord(owner, record);
          return [
            pass,
            {
              ...state,
              pass,
              record,
              problem: null,
              nextAt: null,
              syncing: true,
            },
          ] as const;
        });
        if (token === null) return;
        const passId = token;

        const passState = () => Ref.get(stateRef);
        const isCurrent = Effect.gen(function* () {
          const state = yield* passState();
          return state.owner === owner && state.pass === passId;
        });
        const ensureCurrent = Effect.gen(function* () {
          const state = yield* passState();
          if (state.owner !== owner || state.pass !== passId) {
            return yield* new StoppedFailure();
          }
          return state;
        });
        const sameIdentity = Effect.gen(function* () {
          const current = yield* identity.pipe(
            Effect.orElseSucceed(() => Option.none<Identity>()),
          );
          return (
            Option.isSome(current) &&
            current.value.key === owner &&
            current.value.signedInEpoch === signedInEpoch
          );
        });
        const ensureSameAccount = Effect.gen(function* () {
          yield* ensureCurrent;
          if (!(yield* sameIdentity)) {
            return yield* new StoppedFailure();
          }
        });
        const updateOwned = (change: (state: OwnerState) => OwnerState) =>
          Ref.modify(stateRef, (state) => {
            if (state.owner !== owner || state.pass !== passId) {
              return [false, state] as const;
            }
            const next = change(state);
            if (next.record !== state.record) persistRecord(owner, next.record);
            return [true, next] as const;
          });
        const updateRecord = (
          change: (record: DownloadRecord) => DownloadRecord,
        ) =>
          updateOwned((state) => {
            const record = change(state.record);
            return record === state.record ? state : { ...state, record };
          });
        const setStamp = (key: string, stamp: DownloadStamp) =>
          updateRecord((record) =>
            Object.assign({}, record, {
              stamps: { ...record.stamps, [key]: stamp },
            }),
          );
        const markUnreadable = (key: string, version: string) =>
          updateRecord((record) =>
            Object.assign({}, record, {
              unreadable: { ...record.unreadable, [key]: version },
            }),
          );

        const readStamp = (key: string) =>
          Effect.map(passState(), (state) => state.record.stamps[key]);

        const writeCopy = (articleId: string, copy: AccountCopy) =>
          inAccount(
            owner,
            Effect.gen(function* () {
              const all = yield* library.accountCopies(owner);
              const existing = all.filter((item) =>
                belongsTo(articleId, item.remoteID),
              );
              const hadCopy = existing.some(
                (item) => item.remoteID === copy.remoteID && item.title !== "",
              );
              const next: Array<AccountCopy> = [
                ...existing.filter((item) => item.remoteID !== copy.remoteID),
                copy,
              ];
              yield* library.keepAccountCopies(owner, articleId, next);
              return hadCopy;
            }),
          );

        const haltRef = yield* Ref.make<unknown>(null);
        const streakRef = yield* Ref.make(0);

        const keepArticleAuto = (entry: DownloadEntry) =>
          Effect.gen(function* () {
            const version = entry.contentVersion;
            const source = yield* api.query(
              "readerBootstrap:get",
              { articleId: entry._id },
              DownloadBootstrap,
            );
            yield* ensureSameAccount;
            const article = source?.article;
            if (!source || !article) return yield* new GoneFailure();
            if (
              source.isBook ||
              source.unitIndex !== null ||
              isLicensedBible(article.bible) ||
              (article._id !== undefined && article._id !== entry._id)
            ) {
              yield* markUnreadable(entry._id, version);
              return;
            }
            const copy = copyFrom(entry._id, null, article, null);
            if (copy.paragraphs.length === 0) {
              yield* markUnreadable(entry._id, version);
              return;
            }
            const prior = yield* readStamp(entry._id);
            yield* ensureSameAccount;
            const hadCopy = yield* writeCopy(entry._id, copy);
            const now = yield* Clock.currentTimeMillis;
            yield* setStamp(entry._id, {
              version,
              syncedAt: now,
              automatic: prior?.automatic === true || !hadCopy,
            });
          });

        const keepBookAuto = (entry: DownloadEntry) =>
          Effect.gen(function* () {
            const bundle = yield* api.query(
              "offlineSync:articleBundle",
              { articleId: entry._id, paged: true },
              DownloadBookReply,
            );
            yield* ensureSameAccount;
            if (bundle === null) return yield* new GoneFailure();
            const revisions = new Map<number, number>();
            for (const row of bundle.unitRevisions) {
              revisions.set(
                row.unitIndex,
                Math.max(
                  revisions.get(row.unitIndex) ?? row.revision,
                  row.revision,
                ),
              );
            }
            const count = bundle.article.bookUnitCount ?? 0;
            for (let unit = 0; unit < count; unit += 1) {
              if ((yield* Ref.get(haltRef)) !== null) {
                return yield* new StoppedFailure();
              }
              yield* ensureCurrent;
              const version = String(revisions.get(unit) ?? 0);
              const key = remoteId(entry._id, unit);
              const state = yield* passState();
              const now = yield* Clock.currentTimeMillis;
              const record = state.record;
              if (
                record.declined.includes(key) ||
                record.unreadable[key] === version ||
                fresh(record.stamps[key], version, now)
              ) {
                continue;
              }
              const source = yield* api.query(
                "readerBootstrap:get",
                { articleId: entry._id, unitIndex: unit },
                DownloadBootstrap,
              );
              yield* ensureSameAccount;
              const article = source?.article;
              if (!source || !article) {
                return yield* new GoneFailure();
              }
              if (
                !source.isBook ||
                source.unitIndex !== unit ||
                isLicensedBible(article.bible) ||
                (article._id !== undefined && article._id !== entry._id)
              ) {
                yield* markUnreadable(key, version);
                continue;
              }
              const copy = copyFrom(
                entry._id,
                unit,
                article,
                source.unitTitle ?? null,
              );
              if (copy.paragraphs.length === 0) {
                yield* markUnreadable(key, version);
                continue;
              }
              const prior = yield* readStamp(key);
              yield* ensureSameAccount;
              const hadCopy = yield* writeCopy(entry._id, copy);
              const stamped = yield* Clock.currentTimeMillis;
              yield* setStamp(key, {
                version,
                syncedAt: stamped,
                automatic: prior?.automatic === true || !hadCopy,
              });
            }
            yield* ensureSameAccount;
            const now = yield* Clock.currentTimeMillis;
            yield* updateRecord((record) =>
              Object.assign({}, record, {
                held: {
                  ...record.held,
                  [entry._id]: {
                    version: entry.contentVersion,
                    syncedAt: now,
                  },
                },
              }),
            );
          });

        const processEntry = (entry: DownloadEntry) =>
          Effect.gen(function* () {
            yield* ensureSameAccount;
            if (entry.isBook) yield* keepBookAuto(entry);
            else yield* keepArticleAuto(entry);
            yield* ensureCurrent;
            const changed = yield* updateRecord((record) =>
              Object.assign({}, record, {
                kept: record.kept + 1,
                books: record.books + (entry.isBook ? 1 : 0),
              }),
            );
            if (changed) yield* Ref.set(streakRef, 0);
          });

        const settle = Effect.gen(function* () {
          const manifest = yield* fetchManifest();
          yield* ensureSameAccount;
          const places = new Map(manifest.map((entry) => [entry._id, entry]));
          const before = yield* inAccount(owner, library.accountCopies(owner));
          const downloadedBefore = before.filter((copy) => copy.title !== "");
          const existingBefore = new Set(
            downloadedBefore.map((copy) => copy.remoteID),
          );
          const state = yield* ensureCurrent;
          const leaving = Object.entries(state.record.stamps)
            .filter(
              ([key, stamp]) => stamp.automatic && existingBefore.has(key),
            )
            .map(([key]) => key)
            .filter((key) => !places.has(splitRemoteId(key).articleId));
          let released = new Set<string>();
          if (leaving.length > 0) {
            const chosen = new Set(leaving);
            released = yield* releaseMatching(owner, (copy) =>
              chosen.has(copy.remoteID),
            );
          }
          const existingAfter = new Set(
            downloadedBefore
              .filter((copy) => !released.has(copy.remoteID))
              .map((copy) => copy.remoteID),
          );
          const articlesAfter = new Set(
            downloadedBefore
              .filter((copy) => !released.has(copy.remoteID))
              .map((copy) => splitRemoteId(copy.remoteID).articleId),
          );
          const now = yield* Clock.currentTimeMillis;
          return yield* Ref.modify(stateRef, (current) => {
            if (current.owner !== owner || current.pass !== passId) {
              return [null, current] as const;
            }
            const stamps = Object.fromEntries(
              Object.entries(current.record.stamps).filter(([key]) =>
                existingAfter.has(key),
              ),
            );
            const held = Object.fromEntries(
              Object.entries(current.record.held).filter(([key]) =>
                places.has(key),
              ),
            );
            const unreadable = Object.fromEntries(
              Object.entries(current.record.unreadable).filter(([key]) =>
                places.has(splitRemoteId(key).articleId),
              ),
            );
            const declined = current.record.declined.filter((key) => {
              const { articleId } = splitRemoteId(key);
              return places.has(articleId) && !articlesAfter.has(articleId);
            });
            const base: DownloadRecord = Object.assign({}, current.record, {
              stamps,
              held,
              unreadable,
              declined,
              failed: 0,
            });
            const wanted = manifest.filter(
              (entry) => !declined.includes(entry._id),
            );
            const missing = wanted.filter(
              (entry) => !complete(entry, base, existingAfter, now),
            );
            const waiting = new Set(missing.map((entry) => entry._id));
            const record: DownloadRecord = Object.assign({}, base, {
              total: wanted.length,
              kept: wanted.length - missing.length,
              books: wanted.filter(
                (entry) => entry.isBook && !waiting.has(entry._id),
              ).length,
            });
            persistRecord(owner, record);
            return [missing, { ...current, record }] as const;
          });
        });

        const body = Effect.gen(function* () {
          const missing = yield* settle;
          if (missing === null) return yield* new StoppedFailure();
          const queue = sortEntries(missing);
          const indexRef = yield* Ref.make(0);
          const nextItem = Ref.modify(indexRef, (index) =>
            index < queue.length
              ? ([queue[index] ?? null, index + 1] as const)
              : ([null, index] as const),
          );
          const worker = Effect.gen(function* () {
            while (true) {
              if ((yield* Ref.get(haltRef)) !== null) return;
              if (!(yield* isCurrent)) return;
              const entry = yield* nextItem;
              if (entry === null) return;
              yield* processEntry(entry).pipe(
                Effect.catch((error) =>
                  Effect.gen(function* () {
                    if (isStopped(error)) return;
                    if (isGone(error)) {
                      yield* updateRecord((record) =>
                        Object.assign({}, record, {
                          total: Math.max(0, record.total - 1),
                        }),
                      );
                      return;
                    }
                    const streak = yield* Ref.updateAndGet(
                      streakRef,
                      (value) => value + 1,
                    );
                    if (haltsRun(error) || streak >= CONCURRENCY) {
                      yield* Ref.update(haltRef, (current) => current ?? error);
                      return;
                    }
                    yield* updateRecord((record) =>
                      Object.assign({}, record, {
                        failed: record.failed + 1,
                      }),
                    );
                  }),
                ),
              );
            }
          });
          yield* Effect.forEach(
            Array.from({ length: CONCURRENCY }, (_, index) => index),
            () => worker,
            { concurrency: CONCURRENCY, discard: true },
          );
          yield* ensureCurrent;
          const halted = yield* Ref.get(haltRef);
          if (halted !== null) return yield* Effect.fail(halted);
          yield* ensureSameAccount;
          const finished = yield* Clock.currentTimeMillis;
          yield* Ref.modify(stateRef, (state) => {
            if (state.owner !== owner || state.pass !== passId) {
              return [undefined, state] as const;
            }
            const failed = state.record.failed;
            const record = Object.assign({}, state.record, {
              syncedAt: finished,
              unfinished: false,
            });
            let next: OwnerState = { ...state, record, online: true };
            if (failed > 0) {
              const strikes = state.strikes + 1;
              next = {
                ...next,
                strikes,
                nextAt: finished + waitAfterStrikes(strikes),
                problem: `${failed} ${failed === 1 ? "item" : "items"} didn’t download. Lyrid tries again soon.`,
              };
            } else {
              next = { ...next, strikes: 0, problem: null };
            }
            persistRecord(owner, record);
            return [undefined, next] as const;
          });
        });

        yield* body.pipe(
          Effect.catch((error) =>
            Effect.gen(function* () {
              if (isStopped(error)) return;
              const current = yield* Ref.get(stateRef);
              if (current.owner !== owner || current.pass !== passId) return;
              const now = yield* Clock.currentTimeMillis;
              const offline = isOfflineFailure(error);
              const problemText = isStorageFailure(error)
                ? storageFailed.message
                : passFailed;
              yield* Ref.modify(stateRef, (state) => {
                if (state.owner !== owner || state.pass !== passId) {
                  return [undefined, state] as const;
                }
                const strikes = state.strikes + 1;
                return [
                  undefined,
                  {
                    ...state,
                    strikes,
                    nextAt: now + waitAfterStrikes(strikes),
                    problem: problemText,
                    online: offline ? false : state.online,
                  },
                ] as const;
              });
            }),
          ),
          Effect.ensuring(
            Ref.modify(stateRef, (state) =>
              state.owner === owner && state.pass === passId
                ? ([undefined, { ...state, syncing: false }] as const)
                : ([undefined, state] as const),
            ),
          ),
        );
      });

    const sync = (manual = false): Effect.Effect<void> =>
      Effect.gen(function* () {
        const current = yield* identity.pipe(
          Effect.orElseSucceed(() => Option.none<Identity>()),
        );
        yield* loadOwner(Option.isSome(current) ? current.value.key : null);
        if (!(yield* Ref.get(enabled))) return;
        if (Option.isNone(current) || current.value.signedInEpoch === null)
          return;
        const now = yield* Clock.currentTimeMillis;
        const state = yield* Ref.get(stateRef);
        if (state.syncing) return;
        if (!manual) {
          if (state.nextAt !== null && now < state.nextAt) return;
          const due =
            state.record.unfinished ||
            state.record.failed > 0 ||
            state.record.syncedAt === null ||
            now - state.record.syncedAt >= AUTO_EVERY_MS;
          if (!due) return;
        }
        yield* runPass(current.value);
        if (manual) wakeDaemon();
      });

    const status = Effect.gen(function* () {
      const current = yield* identity;
      yield* loadOwner(Option.getOrNull(Option.map(current, ({ key }) => key)));
      const listed = yield* listing;
      const waiting =
        listed._tag === "Ready"
          ? listed.items.filter((item) => item.unsent).length
          : 0;
      const state = yield* Ref.get(stateRef);
      const on = yield* Ref.get(enabled);
      return {
        enabled: on,
        syncing: state.syncing,
        online: state.online,
        kept: state.record.kept,
        total: state.record.total,
        books: state.record.books,
        failed: state.record.failed,
        syncedAt: state.record.syncedAt,
        problem: state.problem,
        activity: activity(on, state.syncing, state.online, state.record),
        summary: summary(on, state.record),
        waiting,
      } satisfies DownloadStatus;
    });

    const turn = (on: boolean): Effect.Effect<void> =>
      Effect.gen(function* () {
        const current = yield* identity.pipe(
          Effect.orElseSucceed(() => Option.none<Identity>()),
        );
        const key = Option.isSome(current) ? current.value.key : null;
        yield* loadOwner(key);
        yield* Ref.set(enabled, on);
        if (!on) {
          writeSetting(SWITCH, false);
          const prior = yield* Ref.get(stateRef);
          const automatic = new Set(
            Object.entries(prior.record.stamps)
              .filter(([, stamp]) => stamp.automatic)
              .map(([id]) => id),
          );
          yield* Ref.modify(stateRef, (state) => {
            const record = emptyRecord();
            if (state.owner !== null) persistRecord(state.owner, record);
            return [
              undefined,
              {
                ...state,
                record,
                problem: null,
                nextAt: null,
                strikes: 0,
                online: true,
                syncing: false,
                pass: state.pass + 1,
              },
            ] as const;
          });
          let released = new Set<string>();
          if (
            key !== null &&
            Option.isSome(current) &&
            (current.value.signedInEpoch !== null ||
              (yield* Ref.get(unlocked)) === key) &&
            automatic.size > 0
          ) {
            released = yield* releaseMatching(key, (copy) =>
              automatic.has(copy.remoteID),
            ).pipe(
              Effect.catch(() =>
                Ref.modify(stateRef, (state) =>
                  state.owner === key
                    ? ([
                        new Set<string>(),
                        { ...state, problem: releaseFailed },
                      ] as const)
                    : ([new Set<string>(), state] as const),
                ),
              ),
            );
          }
          const stamps = Object.fromEntries(
            Object.entries(prior.record.stamps).filter(
              ([id]) => !released.has(id),
            ),
          );
          yield* Ref.modify(stateRef, (state) => {
            if (state.owner === null) return [undefined, state] as const;
            const record = Object.assign({}, state.record, { stamps });
            persistRecord(state.owner, record);
            return [undefined, { ...state, record }] as const;
          });
          wakeDaemon();
          return;
        }
        writeSetting(SWITCH, null);
        yield* Ref.modify(stateRef, (state) => {
          if (state.owner === null) return [undefined, state] as const;
          const record = Object.assign({}, state.record, { declined: [] });
          persistRecord(state.owner, record);
          return [undefined, { ...state, record }] as const;
        });
        yield* sync(true);
      });

    const clear: Effect.Effect<void> = Effect.gen(function* () {
      const current = yield* identity.pipe(
        Effect.orElseSucceed(() => Option.none<Identity>()),
      );
      const key = Option.isSome(current) ? current.value.key : null;
      yield* loadOwner(key);
      if (key === null || Option.isNone(current)) return;
      const allowed =
        current.value.signedInEpoch !== null ||
        (yield* Ref.get(unlocked)) === key;
      if (!allowed) return;
      const prior = yield* Ref.get(stateRef);
      yield* Ref.modify(stateRef, (state) => {
        if (state.owner !== key) return [undefined, state] as const;
        const record = emptyRecord();
        persistRecord(key, record);
        return [
          undefined,
          {
            ...state,
            record,
            problem: null,
            nextAt: null,
            strikes: 0,
            online: true,
            syncing: false,
            pass: state.pass + 1,
          },
        ] as const;
      });
      const released = yield* releaseMatching(key, () => true).pipe(
        Effect.catch(() =>
          Effect.gen(function* () {
            yield* Ref.modify(stateRef, (state) =>
              state.owner === key
                ? ([undefined, { ...state, problem: releaseFailed }] as const)
                : ([undefined, state] as const),
            );
            return new Set<string>();
          }),
        ),
      );
      const stamps = Object.fromEntries(
        Object.entries(prior.record.stamps).filter(([id]) => !released.has(id)),
      );
      yield* Ref.modify(stateRef, (state) => {
        if (state.owner !== key) return [undefined, state] as const;
        const record = Object.assign({}, state.record, { stamps });
        persistRecord(key, record);
        return [undefined, { ...state, record }] as const;
      });
      wakeDaemon();
    });

    const stopPass = Ref.modify(stateRef, (state) =>
      state.syncing
        ? ([
            undefined,
            {
              ...state,
              syncing: false,
              pass: state.pass + 1,
            },
          ] as const)
        : ([undefined, state] as const),
    );
    yield* AppState.changes.pipe(
      Stream.runForEach((appState) =>
        appState === "active"
          ? Effect.sync(() => {
              Queue.offerUnsafe(wake, undefined);
            })
          : stopPass,
      ),
      Effect.forkScoped,
    );

    yield* Stream.concat(
      Stream.fromEffect(host.currentBinding),
      host.changes,
    ).pipe(
      Stream.switchMap(
        Option.match({
          onNone: () => Stream.empty,
          onSome: ({ id }) =>
            Stream.unwrap(
              Effect.gen(function* () {
                const session = yield* host
                  .sessionFor(id)
                  .pipe(Effect.orElseSucceed(() => null));
                if (session === null) return Stream.empty;
                return Stream.concat(
                  Stream.fromEffect(session.currentState.pipe(Effect.asVoid)),
                  session.changes.pipe(Stream.map(() => undefined)),
                );
              }),
            ),
        }),
      ),
      Stream.runForEach(() => Effect.sync(wakeDaemon)),
      Effect.forkScoped,
    );

    const nextDelay = Effect.gen(function* () {
      if (!(yield* Ref.get(enabled))) return AUTO_EVERY_MS;
      const state = yield* Ref.get(stateRef);
      const now = yield* Clock.currentTimeMillis;
      if (state.syncing) return 1000;
      if (state.nextAt !== null) return Math.max(0, state.nextAt - now);
      const current = yield* identity.pipe(
        Effect.orElseSucceed(() => Option.none<Identity>()),
      );
      if (Option.isNone(current) || current.value.signedInEpoch === null)
        return AUTO_EVERY_MS;
      if (state.owner !== current.value.key) return 0;
      if (
        state.record.unfinished ||
        state.record.failed > 0 ||
        state.record.syncedAt === null
      )
        return 0;
      return Math.max(0, state.record.syncedAt + AUTO_EVERY_MS - now);
    });

    yield* Effect.gen(function* () {
      while (true) {
        const appState = yield* AppState.get;
        if (appState !== "active") {
          yield* Queue.take(wake);
          continue;
        }
        yield* sync(false);
        const delay = yield* nextDelay;
        yield* Effect.race(
          Effect.sleep(`${delay} millis`),
          Queue.take(wake).pipe(Effect.asVoid),
        );
      }
    }).pipe(Effect.forkScoped);

    return Downloads.of({
      owner: Effect.map(
        identity,
        Option.map(({ key }) => key),
      ),

      markDeleted: (key) =>
        saveDeleted((keys) => [...keys.filter((item) => item !== key), key]),

      forget,

      listing,

      status,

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
        const approved = yield* ownerAuth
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
        yield* loadOwner(key);
        yield* inAccount(key, library.keepAccountCopies(key, articleId, found));
        yield* Ref.modify(stateRef, (state) => {
          if (state.owner !== key) return [undefined, state] as const;
          const declined = state.record.declined.filter(
            (id) => id !== articleId && !belongsTo(articleId, id),
          );
          const unreadable = Object.fromEntries(
            Object.entries(state.record.unreadable).filter(
              ([id]) => !belongsTo(articleId, id),
            ),
          );
          if (
            declined.length === state.record.declined.length &&
            Object.keys(unreadable).length ===
              Object.keys(state.record.unreadable).length
          ) {
            return [undefined, state] as const;
          }
          const record = Object.assign({}, state.record, {
            declined,
            unreadable,
          });
          persistRecord(key, record);
          return [undefined, { ...state, record }] as const;
        });
      }),

      remove: Effect.fnUntraced(function* (articleId, deletedFile) {
        const open = yield* access;
        if (open._tag !== "Open") return yield* unlockFailed;
        const { key } = open;
        yield* loadOwner(key);
        if (deletedFile === true) {
          for (const copy of yield* copies(key)) {
            if (splitRemoteId(copy.remoteID).articleId !== articleId) continue;
            for (const paragraph of Object.keys(copy.notes)) {
              yield* inAccount(
                key,
                library.keepAccountDraft(key, {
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
        yield* inAccount(key, library.keepAccountCopies(key, articleId, []));
        yield* Ref.modify(stateRef, (state) => {
          if (state.owner !== key) return [undefined, state] as const;
          const stamps = Object.fromEntries(
            Object.entries(state.record.stamps).filter(
              ([id]) => !belongsTo(articleId, id),
            ),
          );
          const held = Object.fromEntries(
            Object.entries(state.record.held).filter(
              ([id]) => id !== articleId,
            ),
          );
          const unreadable = Object.fromEntries(
            Object.entries(state.record.unreadable).filter(
              ([id]) => !belongsTo(articleId, id),
            ),
          );
          const declined = state.record.declined.includes(articleId)
            ? state.record.declined
            : [...state.record.declined, articleId];
          const record = Object.assign({}, state.record, {
            stamps,
            held,
            unreadable,
            declined,
          });
          persistRecord(key, record);
          return [
            undefined,
            {
              ...state,
              record,
              syncing: false,
              pass: state.pass + 1,
            },
          ] as const;
        });
        wakeDaemon();
      }),

      clear,

      turn,

      sync,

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
