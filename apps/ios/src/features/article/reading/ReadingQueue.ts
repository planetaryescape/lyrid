import { Effect, Schema, Semaphore } from "effect";
import type { AccountApi, AccountApiError } from "../../../account/AccountApi";

type AccountApiShape = typeof AccountApi.Service;
type MutationArgs = Parameters<AccountApiShape["mutation"]>[1];

interface QueuedCheckpoint {
  readonly id: string;
  readonly args: MutationArgs;
}

interface QueueStore {
  readonly accounts: Map<string, Array<QueuedCheckpoint>>;
  readonly lock: Semaphore.Semaphore;
  retryScheduled: boolean;
}

const stores = new WeakMap<object, QueueStore>();

const storeFor = (api: AccountApiShape) => {
  const found = stores.get(api);
  if (found !== undefined) return found;
  const made: QueueStore = {
    accounts: new Map(),
    lock: Semaphore.makeUnsafe(1),
    retryScheduled: false,
  };
  stores.set(api, made);
  return made;
};

const currentAccount = (api: AccountApiShape) =>
  api.account.pipe(Effect.orElseSucceed(() => null));

const transient = (error: AccountApiError) =>
  error.reason === "offline" ||
  error.reason === "failed" ||
  error.reason === "signed_out";

const anyRemaining = (store: QueueStore) =>
  [...store.accounts.values()].some((held) => held.length > 0);

const enqueueFor = (
  api: AccountApiShape,
  account: string,
  key: string,
  args: MutationArgs,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const store = storeFor(api);
    yield* store.lock.withPermits(1)(
      Effect.sync(() => {
        const held = store.accounts.get(account) ?? [];
        const next = [
          ...held.filter((item) => item.id !== key),
          { id: key, args },
        ];
        store.accounts.set(account, next);
      }),
    );
    yield* scheduleRetry(api);
  });

const flushLocked = (api: AccountApiShape): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const store = storeFor(api);
    const account = yield* currentAccount(api);
    if (account === null) return anyRemaining(store);
    const held = store.accounts.get(account) ?? [];
    let remaining = [...held];
    for (const item of held) {
      if ((yield* currentAccount(api)) !== account) break;
      const outcome = yield* api
        .mutation("readingActivity:checkpoint", item.args, Schema.Unknown)
        .pipe(
          Effect.match({
            onSuccess: () => ({ _tag: "Done" as const }),
            onFailure: (error) => ({ _tag: "Failed" as const, error }),
          }),
        );
      if (outcome._tag === "Failed" && transient(outcome.error)) break;
      remaining = remaining.filter((entry) => entry.id !== item.id);
      if (remaining.length === 0) store.accounts.delete(account);
      else store.accounts.set(account, remaining);
      if (outcome._tag === "Failed") continue;
    }
    return anyRemaining(store);
  });

const flushOnce = (api: AccountApiShape): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const store = storeFor(api);
    return yield* store.lock
      .withPermits(1)(flushLocked(api))
      .pipe(Effect.orElseSucceed(() => anyRemaining(store)));
  });

export const flushReadingCheckpoints = (
  api: AccountApiShape,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const remaining = yield* flushOnce(api);
    if (remaining) yield* scheduleRetry(api);
  });

function scheduleRetry(api: AccountApiShape): Effect.Effect<void> {
  return Effect.gen(function* () {
    const store = storeFor(api);
    if (store.retryScheduled || !anyRemaining(store)) return;
    store.retryScheduled = true;
    const loop = Effect.gen(function* () {
      while (anyRemaining(store)) {
        yield* Effect.sleep("950 millis");
        yield* flushOnce(api);
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          store.retryScheduled = false;
        }),
      ),
      Effect.forkDetach,
      Effect.asVoid,
    );
    yield* loop;
  });
}

export const sendReadingCheckpoint = (
  api: AccountApiShape,
  account: string,
  key: string,
  args: MutationArgs,
): Effect.Effect<"sent" | "queued" | "failed"> =>
  Effect.gen(function* () {
    yield* flushReadingCheckpoints(api);
    if ((yield* currentAccount(api)) !== account) {
      yield* enqueueFor(api, account, key, args);
      return "queued" as const;
    }
    const outcome = yield* api
      .mutation("readingActivity:checkpoint", args, Schema.Unknown)
      .pipe(
        Effect.match({
          onSuccess: () => ({ _tag: "Done" as const }),
          onFailure: (error) => ({ _tag: "Failed" as const, error }),
        }),
      );
    if (outcome._tag === "Done") return "sent" as const;
    if (transient(outcome.error)) {
      yield* enqueueFor(api, account, key, args);
      return "queued" as const;
    }
    return "failed" as const;
  });
