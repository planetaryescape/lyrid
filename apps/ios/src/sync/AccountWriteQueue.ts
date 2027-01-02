import { Effect, Option, Schema, Semaphore } from "effect";
import type { AccountApi, AccountApiError } from "../account/AccountApi";
import { Downloads } from "../downloads/Downloads";
import { isFunction } from "../isFunction";
import { htmlPlain, mergedNote, noteHtml } from "../features/notes/noteMarkup";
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
  retryScheduled: boolean;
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
    retryScheduled: false,
  };
  stores.set(api, made);
  return made;
}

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
    return yield* api.account.pipe(Effect.orElseSucceed(() => null));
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

function scheduleRetry(api: AccountApiShape) {
  return Effect.gen(function* () {
    const store = storeFor(api);
    if (store.retryScheduled) return;
    store.retryScheduled = true;
    yield* Effect.sleep("950 millis").pipe(
      Effect.andThen(flushAccountWrites(api)),
      Effect.ensuring(
        Effect.sync(() => {
          store.retryScheduled = false;
        }),
      ),
      Effect.forkDetach,
      Effect.asVoid,
    );
  });
}

export const enqueueOperations = (
  api: AccountApiShape,
  operations: ReadonlyArray<QueuedOperation>,
) =>
  Effect.gen(function* () {
    if (operations.length === 0) return false;
    const account = yield* currentAccount(api);
    if (account === null) return false;
    const store = storeFor(api);
    yield* store.lock.withPermits(1)(
      Effect.sync(() => {
        const held = store.accounts.get(account) ?? [];
        let next = held;
        for (const operation of operations) {
          next = coalesce(next, operation);
        }
        if (next.length === 0) store.accounts.delete(account);
        else store.accounts.set(account, next);
      }),
    );
    yield* scheduleRetry(api);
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
    const store = storeFor(api);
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
    const store = storeFor(api);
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
        return true;
      }),
    );
  });

export const resolveQueuedNote = (api: AccountApiShape, localId: string) =>
  Effect.gen(function* () {
    const account = yield* currentAccount(api);
    if (account === null) return null;
    return storeFor(api).noteIds.get(account)?.get(localId) ?? null;
  });

export const resolveQueuedMark = (api: AccountApiShape, localId: string) =>
  Effect.gen(function* () {
    const account = yield* currentAccount(api);
    if (account === null) return null;
    return storeFor(api).markIds.get(account)?.get(localId) ?? null;
  });

export const queuedOperations = (api: AccountApiShape, scope?: WriteScope) =>
  Effect.gen(function* () {
    const account = yield* currentAccount(api);
    if (account === null) return [];
    const held = storeFor(api).accounts.get(account) ?? [];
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

export const flushAccountWrites = (api: AccountApiShape) =>
  Effect.gen(function* () {
    const store = storeFor(api);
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
              const held =
                store.markIds.get(account) ?? new Map<string, string>();
              held.set(operation.localId, outcome.value);
              store.markIds.set(account, held);
            }
            if (operation._tag === "NoteCreate" && outcome.value !== null) {
              const held =
                store.noteIds.get(account) ?? new Map<string, string>();
              held.set(operation.localId, outcome.value);
              store.noteIds.set(account, held);
            }
            remaining = remaining.filter((op) => op.id !== operation.id);
            if (remaining.length === 0) store.accounts.delete(account);
            else store.accounts.set(account, remaining);
            continue;
          }
          if (transient(outcome.error)) break;
          remaining = remaining.filter((op) => op.id !== operation.id);
          if (remaining.length === 0) store.accounts.delete(account);
          else store.accounts.set(account, remaining);
        }
      }),
    );
    const account = yield* currentAccount(api);
    return account !== null && (store.accounts.get(account)?.length ?? 0) > 0;
  });
