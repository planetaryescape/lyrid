import { AppState } from "@effect/ui-native/kit";
import { Effect, Option, Schema, Semaphore } from "effect";
import type { AccountApi, AccountApiError } from "../account/AccountApi";
import { Downloads } from "../downloads/Downloads";
import { isFunction } from "../isFunction";
import { htmlPlain, mergedNote, noteHtml } from "../features/notes/noteMarkup";
import {
  accountWriteSettings,
  persistAccountWrites,
  restoreAccountWrites,
  type AccountWriteSettings,
} from "./AccountWritePersistence";
import type { CreateNote } from "./NoteMutations";

type AccountApiShape = typeof AccountApi.Service;

export interface WriteScope {
  readonly articleId: string;
  readonly unitIndex: number | null;
}

export interface QueuedPassage {
  readonly text: string;
  readonly paragraphIndex: number;
  readonly occurrence?: number;
}

export type QueuedOperation =
  | {
      readonly _tag: "MarkCreate";
      readonly id: string;
      readonly scope: WriteScope;
      readonly localId: string;
      readonly clientKey: string;
      readonly kind: "highlight" | "underline";
      readonly color?: string;
      readonly passage: QueuedPassage;
    }
  | {
      readonly _tag: "HighlightRemove";
      readonly id: string;
      readonly scope: WriteScope;
      readonly highlightId: string;
    }
  | {
      readonly _tag: "HighlightColor";
      readonly id: string;
      readonly scope: WriteScope;
      readonly highlightId: string;
      readonly color: string;
    }
  | {
      readonly _tag: "NoteCreate";
      readonly id: string;
      readonly scope: WriteScope;
      readonly localId: string;
      readonly input: CreateNote;
      readonly paragraphIndex?: number;
    }
  | {
      readonly _tag: "NoteUpdate";
      readonly id: string;
      readonly noteId: string;
      readonly base: string;
      readonly text: string;
    }
  | {
      readonly _tag: "NoteRemove";
      readonly id: string;
      readonly noteId: string;
    }
  | {
      readonly _tag: "ThreadRemove";
      readonly id: string;
      readonly threadId: string;
    }
  | {
      readonly _tag: "Love";
      readonly id: string;
      readonly articleId: string;
      readonly loved: boolean;
    }
  | {
      readonly _tag: "Save";
      readonly id: string;
      readonly articleId: string;
      readonly saved: boolean;
    }
  | {
      readonly _tag: "Lifecycle";
      readonly id: string;
      readonly articleId: string;
      readonly unitIndex: number | null;
      readonly path: string;
      readonly args: MutationArgs;
      readonly finished: boolean;
    }
  | {
      readonly _tag: "Reflection";
      readonly id: string;
      readonly articleId: string;
      readonly reflectionId: string;
      readonly userResponse: string;
      readonly base: string;
    }
  | {
      readonly _tag: "Impression";
      readonly id: string;
      readonly articleId: string;
      readonly mine: QueuedImpression;
      readonly base: QueuedImpression;
    };

export interface QueuedImpression {
  readonly rating: number | null;
  readonly tags: ReadonlyArray<string>;
  readonly note: string;
}

type MutationArgs = Parameters<AccountApiShape["mutation"]>[1];

interface QueueStore {
  readonly accounts: Map<string, Array<QueuedOperation>>;
  readonly markIds: Map<string, Map<string, string>>;
  readonly noteIds: Map<string, Map<string, string>>;
  readonly lock: Semaphore.Semaphore;
  settings: AccountWriteSettings | undefined;
  loaded: boolean;
  resumeRunning: boolean;
  retryFailures: number;
}

const stores = new WeakMap<object, QueueStore>();
const Anything = Schema.Unknown;
const NoteBody = Schema.NullOr(Schema.Struct({ content: Schema.String }));
const ReflectionBody = Schema.NullOr(
  Schema.Struct({ userResponse: Schema.optionalKey(Schema.String) }),
);
const ImpressionBody = Schema.NullOr(
  Schema.Struct({
    rating: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
    tags: Schema.Array(Schema.String),
    note: Schema.optionalKey(Schema.String),
  }),
);

export const queuedMarkId = (clientKey: string) => `queued-mark:${clientKey}`;
export const queuedNoteId = (clientKey: string) => `queued-note:${clientKey}`;
export const isQueuedMarkId = (id: string) => id.startsWith("queued-mark:");
export const isQueuedNoteId = (id: string) => id.startsWith("queued-note:");

function storeFor(api: AccountApiShape): QueueStore {
  const found = stores.get(api);
  if (found !== undefined) return found;
  const made: QueueStore = {
    accounts: new Map(),
    markIds: new Map(),
    noteIds: new Map(),
    lock: Semaphore.makeUnsafe(1),
    settings: undefined,
    loaded: false,
    resumeRunning: false,
    retryFailures: 0,
  };
  stores.set(api, made);
  return made;
}

const scopedAccountKey = (origin: string | null, account: string) => {
  const reader = /^\d+:/.test(account)
    ? account.slice(account.indexOf(":") + 1)
    : account;
  return origin === null ? reader : `${origin}|${reader}`;
};

const currentAccount = (api: AccountApiShape) =>
  Effect.gen(function* () {
    const downloads = yield* Effect.serviceOption(Downloads);
    if (Option.isSome(downloads)) {
      const owner = yield* downloads.value.owner.pipe(
        Effect.orElseSucceed(() => Option.none()),
        Effect.catchCause(() => Effect.succeedNone),
      );
      if (Option.isSome(owner)) return owner.value;
    }
    const account = yield* api.account.pipe(Effect.orElseSucceed(() => null));
    if (account === null) return null;
    const origin = yield* api.origin.pipe(Effect.orElseSucceed(() => null));
    return scopedAccountKey(origin, account);
  });

const persist = (store: QueueStore, account: string) => {
  persistAccountWrites(
    store.settings,
    account,
    store.accounts.get(account) ?? [],
    store.markIds.get(account) ?? new Map(),
    store.noteIds.get(account) ?? new Map(),
  );
};

const hasPending = (store: QueueStore) =>
  Array.from(store.accounts.values()).some((ops) => ops.length > 0);

const noSettings: AccountWriteSettings | undefined = undefined;

const ensureLoaded = (api: AccountApiShape): Effect.Effect<QueueStore> =>
  Effect.gen(function* () {
    const store = storeFor(api);
    if (!store.loaded) {
      yield* store.lock.withPermits(1)(
        Effect.gen(function* () {
          if (store.loaded) return;
          store.settings = yield* accountWriteSettings.pipe(
            Effect.catchCause(() => Effect.succeed(noSettings)),
          );
          if (store.settings !== undefined) {
            for (const restored of restoreAccountWrites(store.settings)) {
              if (restored.operations.length > 0) {
                store.accounts.set(restored.account, [...restored.operations]);
              }
              if (restored.markIds.size > 0) {
                store.markIds.set(restored.account, new Map(restored.markIds));
              }
              if (restored.noteIds.size > 0) {
                store.noteIds.set(restored.account, new Map(restored.noteIds));
              }
            }
          }
          store.loaded = true;
        }).pipe(
          Effect.catchCause(() =>
            Effect.sync(() => {
              store.loaded = true;
            }),
          ),
        ),
      );
    }
    if (hasPending(store)) yield* startResume(api, store);
    return store;
  });

function coalesce(
  operations: ReadonlyArray<QueuedOperation>,
  next: QueuedOperation,
): Array<QueuedOperation> {
  const replacing = (op: QueuedOperation): boolean => {
    switch (next._tag) {
      case "MarkCreate":
        return op._tag === "MarkCreate" && op.localId === next.localId;
      case "HighlightRemove":
        return (
          (op._tag === "HighlightRemove" &&
            op.highlightId === next.highlightId) ||
          (op._tag === "HighlightColor" && op.highlightId === next.highlightId)
        );
      case "HighlightColor":
        return (
          op._tag === "HighlightColor" && op.highlightId === next.highlightId
        );
      case "NoteCreate":
        return op._tag === "NoteCreate" && op.localId === next.localId;
      case "NoteUpdate":
        return (
          (op._tag === "NoteUpdate" && op.noteId === next.noteId) ||
          (op._tag === "NoteRemove" && op.noteId === next.noteId)
        );
      case "NoteRemove":
        return (
          (op._tag === "NoteRemove" && op.noteId === next.noteId) ||
          (op._tag === "NoteUpdate" && op.noteId === next.noteId)
        );
      case "ThreadRemove":
        return op._tag === "ThreadRemove" && op.threadId === next.threadId;
      case "Love":
        return op._tag === "Love" && op.articleId === next.articleId;
      case "Save":
        return op._tag === "Save" && op.articleId === next.articleId;
      case "Lifecycle":
        return (
          op._tag === "Lifecycle" &&
          op.articleId === next.articleId &&
          op.unitIndex === next.unitIndex
        );
      case "Reflection":
        return (
          op._tag === "Reflection" && op.reflectionId === next.reflectionId
        );
      case "Impression":
        return op._tag === "Impression" && op.articleId === next.articleId;
    }
  };
  let merged: QueuedOperation = next;
  if (next._tag === "NoteUpdate") {
    const prior = operations.find(
      (op) => op._tag === "NoteUpdate" && op.noteId === next.noteId,
    );
    if (prior !== undefined && prior._tag === "NoteUpdate") {
      merged = { ...next, base: prior.base };
    }
  }
  const kept = operations.filter((op) => !replacing(op));
  if (
    merged._tag === "HighlightColor" &&
    operations.some(
      (op) =>
        op._tag === "HighlightRemove" && op.highlightId === merged.highlightId,
    )
  ) {
    return kept;
  }
  if (
    merged._tag === "NoteUpdate" &&
    operations.some(
      (op) => op._tag === "NoteRemove" && op.noteId === merged.noteId,
    )
  ) {
    return kept;
  }
  return [...kept, merged];
}

function startResume(
  api: AccountApiShape,
  store: QueueStore,
): Effect.Effect<void> {
  if (store.resumeRunning) return Effect.void;
  store.resumeRunning = true;
  return Effect.gen(function* () {
    while (hasPending(store)) {
      const delay = Math.min(950 * 2 ** store.retryFailures, 8000);
      yield* Effect.sleep(`${delay} millis`);
      if (!hasPending(store)) break;
      const appState = yield* AppState.get.pipe(
        Effect.orElseSucceed(() => "active" as const),
      );
      if (appState !== "active") continue;
      const pending = yield* flushAccountWrites(api).pipe(
        Effect.orElseSucceed(() => false),
      );
      store.retryFailures = pending
        ? Math.min(store.retryFailures + 1, 4)
        : 0;
    }
  }).pipe(
    Effect.ensuring(
      Effect.suspend(() => {
        store.resumeRunning = false;
        return hasPending(store) ? startResume(api, store) : Effect.void;
      }),
    ),
    Effect.forkDetach,
    Effect.asVoid,
  );
}

export const enqueueOperations = (
  api: AccountApiShape,
  operations: ReadonlyArray<QueuedOperation>,
) =>
  Effect.gen(function* () {
    if (operations.length === 0) return false;
    const account = yield* currentAccount(api);
    if (account === null) return false;
    const store = yield* ensureLoaded(api);
    yield* store.lock.withPermits(1)(
      Effect.sync(() => {
        const held = store.accounts.get(account) ?? [];
        let next = held;
        for (const operation of operations) {
          next = coalesce(next, operation);
        }
        if (next.length === 0) store.accounts.delete(account);
        else store.accounts.set(account, next);
        persist(store, account);
      }),
    );
    store.retryFailures = 0;
    yield* startResume(api, store);
    return true;
  });

export const cancelQueuedLocal = (
  api: AccountApiShape,
  kind: "mark" | "note",
  localId: string,
) =>
  Effect.gen(function* () {
    const account = yield* currentAccount(api);
    if (account === null) return false;
    const store = yield* ensureLoaded(api);
    return yield* store.lock.withPermits(1)(
      Effect.sync(() => {
        const held = store.accounts.get(account) ?? [];
        const next = held.filter((op) =>
          kind === "mark"
            ? !(op._tag === "MarkCreate" && op.localId === localId)
            : !(op._tag === "NoteCreate" && op.localId === localId),
        );
        if (next.length === held.length) return false;
        if (next.length === 0) store.accounts.delete(account);
        else store.accounts.set(account, next);
        persist(store, account);
        return true;
      }),
    );
  });

export const recolorQueuedMark = (
  api: AccountApiShape,
  localId: string,
  color: string,
) =>
  Effect.gen(function* () {
    const account = yield* currentAccount(api);
    if (account === null) return false;
    const store = yield* ensureLoaded(api);
    return yield* store.lock.withPermits(1)(
      Effect.sync(() => {
        const held = store.accounts.get(account) ?? [];
        const next = held.map((op) =>
          op._tag === "MarkCreate" && op.localId === localId
            ? { ...op, color }
            : op,
        );
        if (next.every((op, index) => op === held[index])) return false;
        store.accounts.set(account, next);
        persist(store, account);
        return true;
      }),
    );
  });

export const resolveQueuedNote = (api: AccountApiShape, localId: string) =>
  Effect.gen(function* () {
    const account = yield* currentAccount(api);
    if (account === null) return null;
    return (
      (yield* ensureLoaded(api)).noteIds.get(account)?.get(localId) ?? null
    );
  });

export const resolveQueuedMark = (api: AccountApiShape, localId: string) =>
  Effect.gen(function* () {
    const account = yield* currentAccount(api);
    if (account === null) return null;
    return (
      (yield* ensureLoaded(api)).markIds.get(account)?.get(localId) ?? null
    );
  });

export const queuedOperations = (api: AccountApiShape, scope?: WriteScope) =>
  Effect.gen(function* () {
    const account = yield* currentAccount(api);
    if (account === null) return [];
    const held = (yield* ensureLoaded(api)).accounts.get(account) ?? [];
    return scope === undefined
      ? [...held]
      : held.filter(
          (op) =>
            "scope" in op &&
            op.scope.articleId === scope.articleId &&
            op.scope.unitIndex === scope.unitIndex,
        );
  });

const transient = (error: AccountApiError) =>
  error.reason === "offline" ||
  error.reason === "failed" ||
  error.reason === "signed_out";

function clearDraft(
  operation: Extract<QueuedOperation, { readonly _tag: "NoteCreate" }>,
) {
  const paragraphIndex = operation.paragraphIndex;
  if (paragraphIndex === undefined) return Effect.void;
  return Effect.gen(function* () {
    const downloads = yield* Effect.serviceOption(Downloads);
    if (Option.isNone(downloads)) return;
    const service = downloads.value;
    if (!isFunction(service.drafts) || !isFunction(service.keepDraft)) return;
    const drafts: Readonly<
      Record<string, { readonly words: string; readonly clientKey: string }>
    > = yield* service
      .drafts(operation.scope.articleId)
      .pipe(Effect.catchCause(() => Effect.succeed({})));
    const key = `${operation.scope.unitIndex ?? 0}:${paragraphIndex}`;
    const held = drafts[key];
    if (held === undefined || held.words !== operation.input.contentPlain) {
      return;
    }
    yield* service
      .keepDraft(
        {
          articleId: operation.scope.articleId,
          unitIndex: operation.scope.unitIndex,
          paragraphIndex,
        },
        "",
        "",
      )
      .pipe(Effect.ignoreCause({ log: false }));
  });
}

function mergedWords(mine: string, base: string, theirs: string): string {
  const [local, before, remote] = [mine, base, theirs].map((words) =>
    words.trim(),
  );
  if (remote === before) return mine;
  if (local === before) return theirs;
  if (remote === local || !remote) return mine;
  if (!local || remote.endsWith(local)) return theirs;
  if (local.startsWith(remote)) return mine;
  return `${remote}\n\n${local}`;
}

const execute = (
  api: AccountApiShape,
  operation: QueuedOperation,
): Effect.Effect<string | null, AccountApiError> => {
  switch (operation._tag) {
    case "MarkCreate": {
      const { scope, passage } = operation;
      return api.mutation(
        "highlights:create",
        {
          articleId: scope.articleId,
          kind: operation.kind,
          ...(operation.color === undefined ? {} : { color: operation.color }),
          text: passage.text,
          paragraphIndex: passage.paragraphIndex,
          occurrence: passage.occurrence ?? 0,
          clientKey: operation.clientKey,
          ...(scope.unitIndex === null ? {} : { unitIndex: scope.unitIndex }),
        },
        Schema.NullOr(Schema.String),
      );
    }
    case "HighlightRemove":
      return api
        .mutation(
          "highlights:remove",
          { highlightId: operation.highlightId },
          Anything,
        )
        .pipe(Effect.as(null));
    case "HighlightColor":
      return api
        .mutation(
          "highlights:setColor",
          { highlightId: operation.highlightId, color: operation.color },
          Anything,
        )
        .pipe(Effect.as(null));
    case "NoteCreate":
      return api
        .mutation(
          "userNotes:create",
          operation.input,
          Schema.NullOr(Schema.String),
        )
        .pipe(Effect.tap(() => clearDraft(operation)));
    case "NoteUpdate":
      return Effect.gen(function* () {
        const found = yield* api.query(
          "userNotes:getBody",
          { noteId: operation.noteId },
          NoteBody,
        );
        if (found === null) return null;
        const words = noteHtml(operation.text, operation.base);
        const content =
          found.content === operation.base
            ? words
            : mergedNote(words, operation.base, found.content);
        if (content === found.content) return null;
        const contentPlain = htmlPlain(content);
        yield* api.mutation(
          "userNotes:update",
          { noteId: operation.noteId, content, contentPlain },
          Schema.Null,
        );
        return null;
      });
    case "NoteRemove":
      return api
        .mutation("userNotes:remove", { noteId: operation.noteId }, Schema.Null)
        .pipe(Effect.as(null));
    case "ThreadRemove":
      return api
        .mutation(
          "companionThreads:remove",
          { threadId: operation.threadId },
          Schema.Null,
        )
        .pipe(Effect.as(null));
    case "Love":
      return api
        .mutation(
          operation.loved ? "lovedArticles:love" : "lovedArticles:unlove",
          { articleId: operation.articleId },
          Anything,
        )
        .pipe(Effect.as(null));
    case "Save":
      return api
        .mutation(
          operation.saved ? "savedArticles:save" : "savedArticles:unsave",
          { articleId: operation.articleId },
          Anything,
        )
        .pipe(Effect.as(null));
    case "Lifecycle":
      return api
        .mutation(operation.path, operation.args, Anything)
        .pipe(Effect.as(null));
    case "Reflection":
      return Effect.gen(function* () {
        const found = yield* api.query(
          "reflections:getByArticle",
          { articleId: operation.articleId },
          ReflectionBody,
        );
        const theirs = found?.userResponse ?? "";
        const merged = mergedWords(
          operation.userResponse,
          operation.base,
          theirs,
        );
        if (merged !== theirs) {
          yield* api.mutation(
            "reflections:saveResponse",
            { reflectionId: operation.reflectionId, userResponse: merged },
            Anything,
          );
        }
        return null;
      });
    case "Impression":
      return Effect.gen(function* () {
        const remote = yield* api.query(
          "impressions:getByArticle",
          { articleId: operation.articleId },
          ImpressionBody,
        );
        const theirs: QueuedImpression = {
          rating: remote?.rating ?? null,
          tags: remote?.tags ?? [],
          note: remote?.note ?? "",
        };
        const added = operation.mine.tags.filter(
          (tag) => !operation.base.tags.includes(tag),
        );
        const removed = operation.base.tags.filter(
          (tag) => !operation.mine.tags.includes(tag),
        );
        const rated = operation.mine.rating !== operation.base.rating;
        const tagged = added.length > 0 || removed.length > 0;
        const impression: QueuedImpression = {
          rating: rated ? operation.mine.rating : theirs.rating,
          tags: [
            ...theirs.tags.filter(
              (tag) => !removed.includes(tag) && !added.includes(tag),
            ),
            ...added,
          ],
          note: mergedWords(
            operation.mine.note,
            operation.base.note,
            theirs.note,
          ),
        };
        const noted = impression.note.trim() !== theirs.note.trim();
        if (rated || tagged || noted) {
          yield* api.mutation(
            "impressions:save",
            {
              articleId: operation.articleId,
              ...(rated ? { rating: impression.rating } : {}),
              ...(tagged ? { tags: [...impression.tags] } : {}),
              ...(noted ? { note: impression.note } : {}),
            },
            Anything,
          );
        }
        return null;
      });
  }
};

export const flushAccountWrites = (
  api: AccountApiShape,
): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const store = yield* ensureLoaded(api);
    yield* store.lock.withPermits(1)(
      Effect.gen(function* () {
        const account = yield* currentAccount(api);
        if (account === null) return;
        const held = store.accounts.get(account) ?? [];
        let remaining = [...held];
        for (const operation of held) {
          const outcome = yield* execute(api, operation).pipe(
            Effect.match({
              onSuccess: (value) => ({ _tag: "Done" as const, value }),
              onFailure: (error) => ({ _tag: "Failed" as const, error }),
            }),
          );
          if (outcome._tag === "Done") {
            if (operation._tag === "MarkCreate" && outcome.value !== null) {
              const ids =
                store.markIds.get(account) ?? new Map<string, string>();
              ids.set(operation.localId, outcome.value);
              store.markIds.set(account, ids);
            }
            if (operation._tag === "NoteCreate" && outcome.value !== null) {
              const ids =
                store.noteIds.get(account) ?? new Map<string, string>();
              ids.set(operation.localId, outcome.value);
              store.noteIds.set(account, ids);
            }
            remaining = remaining.filter((op) => op.id !== operation.id);
            if (remaining.length === 0) store.accounts.delete(account);
            else store.accounts.set(account, remaining);
            persist(store, account);
            continue;
          }
          if (transient(outcome.error)) break;
          remaining = remaining.filter((op) => op.id !== operation.id);
          if (remaining.length === 0) store.accounts.delete(account);
          else store.accounts.set(account, remaining);
          persist(store, account);
        }
      }),
    );
    const account = yield* currentAccount(api);
    return account !== null && (store.accounts.get(account)?.length ?? 0) > 0;
  });
