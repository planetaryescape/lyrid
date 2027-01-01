import { expect, it } from "@effect/vitest";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Redacted,
  Ref,
  Scope,
  Stream,
} from "effect";
import {
  SavedServerHost,
  SavedServerHostLive,
  SavedServerSaveRejected,
  SavedServerState,
  SavedServerWriteUncertain,
} from "../src/app/SavedServerHost";
import {
  SelectedServerStorageError,
  SelectedServerStore,
} from "../src/discovery/NativeSelectedServerStore";
import { PersistedServerOrigin } from "../src/discovery/PersistedServerOrigin";

const a = PersistedServerOrigin.make("https://a.example.test");
const b = PersistedServerOrigin.make("https://b.example.test");
const c = PersistedServerOrigin.make("https://c.example.test");
const saved = (origin: PersistedServerOrigin) =>
  SavedServerState.Saved({ origin: Redacted.make(origin) });
const observed = (host: SavedServerHost["Service"]) =>
  Stream.runHead(
    host.changes.pipe(Stream.filter((state) => state._tag !== "Loading")),
  );

const makeStore = Effect.fnUntraced(function* (
  initial: Option.Option<PersistedServerOrigin>,
) {
  const record = yield* Ref.make(initial);
  const reads = yield* Ref.make(0);
  const writes = yield* Ref.make<ReadonlyArray<string>>([]);
  const reading = yield* Ref.make<SelectedServerStore["Service"]["read"]>(
    Ref.get(record),
  );
  const writing = yield* Ref.make<SelectedServerStore["Service"]["write"]>(
    (origin) =>
      Ref.set(record, Option.some(PersistedServerOrigin.make(origin))),
  );
  const layer = SavedServerHostLive.pipe(
    Layer.provide(
      Layer.succeed(SelectedServerStore, {
        read: Ref.update(reads, (count) => count + 1).pipe(
          Effect.andThen(Ref.get(reading)),
          Effect.flatten,
        ),
        write: (origin) =>
          Ref.update(writes, (values) => [...values, origin]).pipe(
            Effect.andThen(Ref.get(writing)),
            Effect.flatMap((write) => write(origin)),
          ),
        clear: Effect.die("Unexpected selected server clear"),
      }),
    ),
  );
  return { record, reads, writes, reading, writing, layer };
});

it.effect("saves only against the observed and freshly read prior origin", () =>
  Effect.gen(function* () {
    const store = yield* makeStore(Option.none());
    yield* Effect.gen(function* () {
      const host = yield* SavedServerHost;
      expect(yield* observed(host)).toEqual(
        Option.some(SavedServerState.Missing()),
      );
      yield* host.save({ expected: Option.none(), origin: a });
      expect(yield* observed(host)).toEqual(Option.some(saved(a)));
      expect(
        yield* Effect.flip(host.save({ expected: Option.none(), origin: b })),
      ).toEqual(new SavedServerSaveRejected({ reason: "changed" }));
      yield* host.save({ expected: Option.some(a), origin: b });
      yield* host.save({ expected: Option.some(b), origin: b });
      expect(yield* Ref.get(store.writes)).toEqual([a, b]);

      yield* Ref.set(store.record, Option.some(c));
      expect(
        yield* Effect.flip(host.save({ expected: Option.some(b), origin: a })),
      ).toEqual(new SavedServerSaveRejected({ reason: "changed" }));
      expect(yield* observed(host)).toEqual(Option.some(saved(c)));
      expect(yield* Ref.get(store.record)).toEqual(Option.some(c));
      expect(yield* Ref.get(store.writes)).toEqual([a, b]);
    }).pipe(Effect.provide(store.layer));
  }).pipe(Effect.scoped),
);

for (const reason of [
  "locked",
  "corrupt",
  "unavailable",
  "invalidOrigin",
] as const) {
  it.effect(`does not save or repair a ${reason} initial read`, () =>
    Effect.gen(function* () {
      const store = yield* makeStore(Option.some(a));
      yield* Ref.set(
        store.reading,
        Effect.fail(new SelectedServerStorageError({ reason })),
      );
      yield* Effect.gen(function* () {
        const host = yield* SavedServerHost;
        expect(yield* observed(host)).toEqual(
          Option.some(SavedServerState.ReadFailed({ reason })),
        );
        expect(
          yield* Effect.flip(host.save({ expected: Option.none(), origin: b })),
        ).toEqual(new SavedServerSaveRejected({ reason: "read_required" }));
        expect(yield* Ref.get(store.reads)).toBe(1);
        expect(yield* Ref.get(store.writes)).toEqual([]);
        expect(yield* Ref.get(store.record)).toEqual(Option.some(a));
      }).pipe(Effect.provide(store.layer));
    }).pipe(Effect.scoped),
  );
}

it.effect(
  "keeps hydration single flight and cancels a save waiting behind it",
  () =>
    Effect.gen(function* () {
      const store = yield* makeStore(Option.some(a));
      const started = yield* Deferred.make<void>();
      const loaded =
        yield* Deferred.make<Option.Option<PersistedServerOrigin>>();
      yield* Ref.set(
        store.reading,
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(loaded)),
        ),
      );
      yield* Effect.gen(function* () {
        const host = yield* SavedServerHost;
        yield* Deferred.await(started);
        yield* host.retry;
        yield* host.retry;
        const pending = yield* host
          .save({ expected: Option.some(a), origin: b })
          .pipe(Effect.forkChild);
        yield* Fiber.interrupt(pending);
        expect(yield* Ref.get(store.reads)).toBe(1);
        expect(yield* Ref.get(store.writes)).toEqual([]);
        yield* Ref.set(store.reading, Ref.get(store.record));
        yield* Deferred.succeed(loaded, Option.some(a));
        expect(yield* observed(host)).toEqual(Option.some(saved(a)));
        yield* host.save({ expected: Option.some(a), origin: b });
        expect(yield* observed(host)).toEqual(Option.some(saved(b)));
      }).pipe(Effect.provide(store.layer));
    }).pipe(Effect.scoped),
);

it.effect("cancels during the preflight read without dispatching a write", () =>
  Effect.gen(function* () {
    const store = yield* makeStore(Option.some(a));
    yield* Effect.gen(function* () {
      const host = yield* SavedServerHost;
      yield* observed(host);
      const started = yield* Deferred.make<void>();
      const loaded =
        yield* Deferred.make<Option.Option<PersistedServerOrigin>>();
      yield* Ref.set(
        store.reading,
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(loaded)),
        ),
      );
      const pending = yield* host
        .save({ expected: Option.some(a), origin: b })
        .pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* Fiber.interrupt(pending);
      yield* Deferred.succeed(loaded, Option.some(c));
      expect(yield* observed(host)).toEqual(Option.some(saved(a)));
      expect(yield* Ref.get(store.writes)).toEqual([]);
      yield* Ref.set(store.reading, Ref.get(store.record));
      yield* host.save({ expected: Option.some(a), origin: b });
      expect(yield* Ref.get(store.record)).toEqual(Option.some(b));
    }).pipe(Effect.provide(store.layer));
  }).pipe(Effect.scoped),
);

it.effect(
  "does not replace a known origin when its preflight read is locked",
  () =>
    Effect.gen(function* () {
      const store = yield* makeStore(Option.some(a));
      yield* Effect.gen(function* () {
        const host = yield* SavedServerHost;
        yield* observed(host);
        yield* Ref.set(
          store.reading,
          Effect.fail(new SelectedServerStorageError({ reason: "locked" })),
        );
        expect(
          yield* Effect.flip(
            host.save({ expected: Option.some(a), origin: b }),
          ),
        ).toEqual(new SavedServerSaveRejected({ reason: "read_required" }));
        expect(yield* observed(host)).toEqual(
          Option.some(SavedServerState.ReadFailed({ reason: "locked" })),
        );
        expect(yield* Ref.get(store.record)).toEqual(Option.some(a));
        expect(yield* Ref.get(store.writes)).toEqual([]);
      }).pipe(Effect.provide(store.layer));
    }).pipe(Effect.scoped),
);

it.effect(
  "finishes a pending retry before saving without publishing its old origin later",
  () =>
    Effect.gen(function* () {
      const store = yield* makeStore(Option.some(a));
      yield* Effect.gen(function* () {
        const host = yield* SavedServerHost;
        yield* observed(host);
        const started = yield* Deferred.make<void>();
        const loaded =
          yield* Deferred.make<Option.Option<PersistedServerOrigin>>();
        yield* Ref.set(
          store.reading,
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(loaded)),
          ),
        );
        yield* host.retry;
        yield* Deferred.await(started);
        yield* host.retry;
        const pending = yield* host
          .save({ expected: Option.some(a), origin: b })
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        expect(yield* Ref.get(store.reads)).toBe(2);
        expect(yield* Ref.get(store.writes)).toEqual([]);
        yield* Ref.set(store.reading, Ref.get(store.record));
        yield* Deferred.succeed(loaded, Option.some(a));
        yield* Fiber.join(pending);
        expect(yield* observed(host)).toEqual(Option.some(saved(b)));
        expect(yield* Ref.get(store.reads)).toBe(3);
        expect(yield* Ref.get(store.record)).toEqual(Option.some(b));
      }).pipe(Effect.provide(store.layer));
    }).pipe(Effect.scoped),
);

it.effect(
  "settles a dispatched native Promise before cancellation releases the writer",
  () =>
    Effect.gen(function* () {
      const store = yield* makeStore(Option.some(a));
      const started = yield* Deferred.make<() => void>();
      yield* Ref.set(store.writing, (origin) =>
        Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              Deferred.doneUnsafe(started, Exit.succeed(resolve));
            }),
        ).pipe(
          Effect.andThen(
            Ref.set(
              store.record,
              Option.some(PersistedServerOrigin.make(origin)),
            ),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const host = yield* SavedServerHost;
        yield* observed(host);
        const pending = yield* host
          .save({ expected: Option.some(a), origin: b })
          .pipe(Effect.forkChild);
        const settle = yield* Deferred.await(started);
        const cancellation = yield* Fiber.interrupt(pending).pipe(
          Effect.forkChild,
        );
        const competing = yield* host
          .save({ expected: Option.some(a), origin: c })
          .pipe(Effect.flip, Effect.forkChild);
        yield* host.retry;
        yield* host.retry;
        yield* Effect.yieldNow;
        expect(cancellation.pollUnsafe()).toBeUndefined();
        expect(yield* Ref.get(store.reads)).toBe(2);
        expect(yield* Ref.get(store.writes)).toEqual([b]);
        settle();
        yield* Fiber.join(cancellation);
        expect(yield* Fiber.join(competing)).toEqual(
          new SavedServerSaveRejected({ reason: "changed" }),
        );
        const exit = yield* Fiber.await(pending);
        expect(
          Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause),
        ).toBe(true);
        expect(yield* observed(host)).toEqual(Option.some(saved(b)));
        expect(yield* Ref.get(store.record)).toEqual(Option.some(b));
        expect(yield* Ref.get(store.writes)).toEqual([b]);
      }).pipe(Effect.provide(store.layer));
    }).pipe(Effect.scoped),
);

it.effect(
  "distinguishes a missing prior selection from an unexpectedly missing replacement",
  () =>
    Effect.gen(function* () {
      const store = yield* makeStore(Option.none());
      yield* Ref.set(store.writing, () =>
        Effect.fail(new SelectedServerStorageError({ reason: "unavailable" })),
      );
      yield* Effect.gen(function* () {
        const host = yield* SavedServerHost;
        yield* observed(host);
        expect(
          yield* Effect.flip(host.save({ expected: Option.none(), origin: b })),
        ).toEqual(
          new SavedServerWriteUncertain({
            reason: "unavailable",
            readback: "prior",
          }),
        );
        expect(yield* observed(host)).toEqual(
          Option.some(SavedServerState.Missing()),
        );
        expect(
          yield* Effect.flip(host.save({ expected: Option.none(), origin: c })),
        ).toEqual(new SavedServerSaveRejected({ reason: "read_required" }));
        expect(yield* Ref.get(store.record)).toEqual(Option.none());
        expect(yield* Ref.get(store.writes)).toEqual([b]);
      }).pipe(Effect.provide(store.layer));
    }).pipe(Effect.scoped),
);

for (const readback of [
  "candidate",
  "prior",
  "unexpected",
  "missing",
  "unknown",
] as const) {
  it.effect(
    `reports ${readback} after a failed acknowledgement and requires an explicit read`,
    () =>
      Effect.gen(function* () {
        const store = yield* makeStore(Option.some(a));
        yield* Ref.set(store.writing, () =>
          Effect.gen(function* () {
            const value = {
              candidate: b,
              prior: a,
              unexpected: c,
              missing: undefined,
              unknown: b,
            }[readback];
            yield* Ref.set(store.record, Option.fromUndefinedOr(value));
            if (readback === "unknown") {
              yield* Ref.set(
                store.reading,
                Effect.fail(
                  new SelectedServerStorageError({ reason: "locked" }),
                ),
              );
            }
            return yield* new SelectedServerStorageError({
              reason: "unavailable",
            });
          }),
        );
        yield* Effect.gen(function* () {
          const host = yield* SavedServerHost;
          yield* observed(host);
          expect(
            yield* Effect.flip(
              host.save({ expected: Option.some(a), origin: b }),
            ),
          ).toEqual(
            new SavedServerWriteUncertain({ reason: "unavailable", readback }),
          );
          expect(
            yield* Effect.flip(
              host.save({ expected: Option.some(b), origin: c }),
            ),
          ).toEqual(new SavedServerSaveRejected({ reason: "read_required" }));
          expect(yield* Ref.get(store.reads)).toBe(3);
          expect(yield* Ref.get(store.writes)).toEqual([b]);
          if (readback === "unknown") {
            expect(yield* observed(host)).toEqual(
              Option.some(SavedServerState.ReadFailed({ reason: "locked" })),
            );
            yield* host.retry;
            yield* observed(host);
            expect(
              yield* Effect.flip(
                host.save({ expected: Option.some(b), origin: c }),
              ),
            ).toEqual(new SavedServerSaveRejected({ reason: "read_required" }));
          }

          yield* Ref.set(store.record, Option.some(b));
          yield* Ref.set(store.reading, Ref.get(store.record));
          yield* Ref.set(store.writing, (origin) =>
            Ref.set(
              store.record,
              Option.some(PersistedServerOrigin.make(origin)),
            ),
          );
          yield* host.retry;
          yield* observed(host);
          yield* host.save({ expected: Option.some(b), origin: c });
          expect(yield* Ref.get(store.record)).toEqual(Option.some(c));
          expect(yield* Ref.get(store.writes)).toEqual([b, c]);
        }).pipe(Effect.provide(store.layer));
      }).pipe(Effect.scoped),
  );
}

it.effect("does not let a read requested before uncertainty resolve it", () =>
  Effect.gen(function* () {
    const store = yield* makeStore(Option.some(a));
    const started = yield* Deferred.make<void>();
    const settle = yield* Deferred.make<void>();
    yield* Ref.set(store.writing, () =>
      Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(settle)),
        Effect.andThen(Ref.set(store.record, Option.some(b))),
        Effect.andThen(
          Effect.fail(new SelectedServerStorageError({ reason: "corrupt" })),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      const host = yield* SavedServerHost;
      yield* observed(host);
      const pending = yield* host
        .save({ expected: Option.some(a), origin: b })
        .pipe(Effect.flip, Effect.forkChild);
      yield* Deferred.await(started);
      yield* host.retry;
      yield* host.retry;
      yield* Deferred.succeed(settle, undefined);
      expect(yield* Fiber.join(pending)).toEqual(
        new SavedServerWriteUncertain({
          reason: "corrupt",
          readback: "candidate",
        }),
      );
      yield* observed(host);
      expect(
        yield* Effect.flip(host.save({ expected: Option.some(b), origin: c })),
      ).toEqual(new SavedServerSaveRejected({ reason: "read_required" }));
      expect(yield* Ref.get(store.reads)).toBe(4);
      expect(yield* Ref.get(store.writes)).toEqual([b]);
      yield* host.retry;
      yield* observed(host);
      yield* host.save({ expected: Option.some(b), origin: b });
      expect(yield* Ref.get(store.writes)).toEqual([b]);
    }).pipe(Effect.provide(store.layer));
  }).pipe(Effect.scoped),
);

it.effect(
  "finishes uncertain readback before releasing an interrupted save",
  () =>
    Effect.gen(function* () {
      const store = yield* makeStore(Option.some(a));
      const reading = yield* Deferred.make<void>();
      const settle =
        yield* Deferred.make<Option.Option<PersistedServerOrigin>>();
      yield* Ref.set(store.writing, () =>
        Ref.set(
          store.reading,
          Deferred.succeed(reading, undefined).pipe(
            Effect.andThen(Deferred.await(settle)),
          ),
        ).pipe(
          Effect.andThen(Ref.set(store.record, Option.some(b))),
          Effect.andThen(
            Effect.fail(
              new SelectedServerStorageError({ reason: "unavailable" }),
            ),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const host = yield* SavedServerHost;
        yield* observed(host);
        const pending = yield* host
          .save({ expected: Option.some(a), origin: b })
          .pipe(Effect.forkChild);
        yield* Deferred.await(reading);
        const cancellation = yield* Fiber.interrupt(pending).pipe(
          Effect.forkChild,
        );
        const competing = yield* host
          .save({ expected: Option.some(b), origin: c })
          .pipe(Effect.flip, Effect.forkChild);
        yield* Effect.yieldNow;
        expect(cancellation.pollUnsafe()).toBeUndefined();
        expect(yield* Ref.get(store.reads)).toBe(3);
        expect(yield* Ref.get(store.writes)).toEqual([b]);
        yield* Deferred.succeed(settle, Option.some(b));
        yield* Fiber.join(cancellation);
        expect(yield* Fiber.join(competing)).toEqual(
          new SavedServerSaveRejected({ reason: "read_required" }),
        );
        expect(yield* observed(host)).toEqual(Option.some(saved(b)));
        expect(yield* Ref.get(store.record)).toEqual(Option.some(b));
        expect(yield* Ref.get(store.writes)).toEqual([b]);
      }).pipe(Effect.provide(store.layer));
    }).pipe(Effect.scoped),
);

it.effect("waits for a dispatched write when the app-owned layer closes", () =>
  Effect.gen(function* () {
    const store = yield* makeStore(Option.some(a));
    const started = yield* Deferred.make<void>();
    const settle = yield* Deferred.make<void>();
    yield* Ref.set(store.writing, () =>
      Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(settle)),
        Effect.andThen(Ref.set(store.record, Option.some(b))),
      ),
    );
    const scope = yield* Scope.make();
    const context = yield* Layer.buildWithScope(store.layer, scope);
    const host = Context.get(context, SavedServerHost);
    yield* observed(host);
    const pending = yield* host
      .save({ expected: Option.some(a), origin: b })
      .pipe(Effect.forkChild);
    yield* Deferred.await(started);
    const closing = yield* Scope.close(scope, Exit.void).pipe(Effect.forkChild);
    yield* Effect.yieldNow;
    expect(closing.pollUnsafe()).toBeUndefined();
    yield* Deferred.succeed(settle, undefined);
    yield* Fiber.join(closing);
    expect(yield* Ref.get(store.record)).toEqual(Option.some(b));
    expect(yield* Ref.get(store.writes)).toEqual([b]);
    expect(Exit.isFailure(yield* Fiber.await(pending))).toBe(true);
  }).pipe(Effect.scoped),
);
