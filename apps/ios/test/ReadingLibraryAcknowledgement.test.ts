import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Ref } from "effect";
import { ReadingLibrary } from "../src/library/ReadingLibrary";
import {
  account,
  other,
  storyId,
  key,
  row,
  prepareInput,
  receipt,
  created,
  makeNoteFixture,
} from "./fixtures/NoteAcknowledgements";

describe("account paragraph note acknowledgement", () => {
  it.effect(
    "persists accepted Pending without replacing later edits or deletion",
    () =>
      Effect.gen(function* () {
        for (const text of ["AB", ""]) {
          const fixture = yield* makeNoteFixture();
          yield* Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            yield* library.activate(account);
            const first = yield* library.prepareAccountParagraphNote(
              account,
              prepareInput(yield* library.openAccount(account, storyId)),
            );
            yield* library.saveAccountNote(account, {
              ...prepareInput(yield* library.openAccount(account, storyId)),
              text,
            });
            const accepted = yield* library.acknowledgeAccountParagraphNote(
              account,
              {
                receipt: receipt(first),
                outcome: created(),
              },
            );
            expect(accepted.action).toEqual({ _tag: "Pending" });
            expect(accepted.acknowledgement).toBeUndefined();
            const stored = yield* fixture.story();
            expect(stored.notes).toEqual(text === "" ? {} : { "0": text });
            expect(stored.sync).toMatchObject({
              notes: { "0": "A" },
              noteIDs: { "0": "note" },
              noteKeys: {},
              noteTries: {},
              sendingNotes: {},
            });
            expect(fixture.commits).toHaveLength(3);
            expect(fixture.commits.at(-1)?.rows[0]).toMatchObject({
              id: storyId.toLowerCase(),
              rank: 70,
            });
            for (const original of fixture.originals.slice(1)) {
              expect(fixture.rows.get(original.id)).toEqual(original);
            }
            expect(
              yield* Effect.flip(
                library.acknowledgeAccountParagraphNote(account, {
                  receipt: receipt(first),
                  outcome: created(),
                }),
              ),
            ).toMatchObject({ _tag: "Library.NoteReconciliationRequired" });
          }).pipe(Effect.provide(fixture.layer));
        }
      }),
  );

  it.effect(
    "invalidates identical preparations and same-key A to AB to A callbacks",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeNoteFixture();
        yield* Effect.gen(function* () {
          const library = yield* ReadingLibrary;
          yield* library.activate(account);
          const prepare = () =>
            Effect.gen(function* () {
              return yield* library.prepareAccountParagraphNote(
                account,
                prepareInput(yield* library.openAccount(account, storyId)),
              );
            });
          const first = yield* prepare();
          const identical = yield* prepare();
          expect(first.action).toMatchObject({
            clientKey: key.toUpperCase(),
            words: "A",
          });
          const edit = (text: string) =>
            Effect.gen(function* () {
              yield* library.saveAccountNote(account, {
                ...prepareInput(yield* library.openAccount(account, storyId)),
                text,
              });
            });
          yield* edit("AB");
          const middle = yield* prepare();
          yield* edit("A");
          const latest = yield* prepare();
          expect(latest.action).toMatchObject({
            clientKey: key.toUpperCase(),
            words: "A",
            retry: true,
          });
          const before = fixture.commits.length;
          for (const old of [first, identical, middle]) {
            expect(
              yield* Effect.flip(
                library.acknowledgeAccountParagraphNote(account, {
                  receipt: receipt(old),
                  outcome: created(),
                }),
              ),
            ).toMatchObject({ _tag: "Library.NoteReconciliationRequired" });
          }
          expect(fixture.commits).toHaveLength(before);
          const accepted = yield* library.acknowledgeAccountParagraphNote(
            account,
            {
              receipt: receipt(latest),
              outcome: created(),
            },
          );
          expect(accepted.action._tag).toBe("Settled");
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "keeps restored writing after removal and refuses its older update",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeNoteFixture("AB", "A");
        yield* Effect.gen(function* () {
          const library = yield* ReadingLibrary;
          yield* library.activate(account);
          const update = yield* library.prepareAccountParagraphNote(
            account,
            prepareInput(yield* library.openAccount(account, storyId), [
              row("A"),
            ]),
          );
          expect(update.action._tag).toBe("Update");
          yield* library.saveAccountNote(account, {
            ...prepareInput(yield* library.openAccount(account, storyId)),
            text: "",
          });
          const removal = yield* library.prepareAccountParagraphNote(
            account,
            prepareInput(yield* library.openAccount(account, storyId), [
              row("A"),
            ]),
          );
          expect(removal.action._tag).toBe("Remove");
          yield* library.saveAccountNote(account, {
            ...prepareInput(yield* library.openAccount(account, storyId)),
            text: "Restored",
          });
          const accepted = yield* library.acknowledgeAccountParagraphNote(
            account,
            {
              receipt: receipt(removal),
              outcome: { _tag: "Removed" },
            },
          );
          expect(accepted.action._tag).toBe("Pending");
          expect(yield* fixture.story()).toMatchObject({
            notes: { "0": "Restored" },
            sync: { notes: {}, noteIDs: {}, sendingNotes: {} },
          });
          expect(
            yield* Effect.flip(
              library.acknowledgeAccountParagraphNote(account, {
                receipt: receipt(update),
                outcome: { _tag: "Updated" },
              }),
            ),
          ).toMatchObject({ _tag: "Library.NoteReconciliationRequired" });
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect("checks the current story after a queued local save", () =>
    Effect.gen(function* () {
      const fixture = yield* makeNoteFixture("AB", "A");
      yield* Effect.gen(function* () {
        const library = yield* ReadingLibrary;
        yield* library.activate(account);
        const prepared = yield* library.prepareAccountParagraphNote(
          account,
          prepareInput(yield* library.openAccount(account, storyId), [
            row("A"),
          ]),
        );
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        fixture.pause(
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
          ),
        );
        const saving = yield* library
          .saveAccountNote(account, {
            ...prepareInput(yield* library.openAccount(account, storyId)),
            text: "ABC",
          })
          .pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        const acknowledging = yield* library
          .acknowledgeAccountParagraphNote(account, {
            receipt: receipt(prepared),
            outcome: { _tag: "Updated" },
          })
          .pipe(Effect.forkChild);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(saving);
        expect((yield* Fiber.join(acknowledging)).action._tag).toBe("Pending");
        expect(yield* fixture.story()).toMatchObject({
          notes: { "0": "ABC" },
          sync: { notes: { "0": "AB" } },
        });
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect(
    "invalidates callbacks on reload, owner switch back and a new runtime",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeNoteFixture();
        const old = yield* Effect.gen(function* () {
          const library = yield* ReadingLibrary;
          yield* library.activate(account);
          const prepare = () =>
            Effect.gen(function* () {
              return yield* library.prepareAccountParagraphNote(
                account,
                prepareInput(yield* library.openAccount(account, storyId)),
              );
            });
          const reloaded = yield* prepare();
          yield* library.reload;
          expect(
            yield* Effect.flip(
              library.acknowledgeAccountParagraphNote(account, {
                receipt: receipt(reloaded),
                outcome: created(),
              }),
            ),
          ).toMatchObject({ _tag: "Library.NoteReconciliationRequired" });
          const switched = yield* prepare();
          yield* library.activate(other);
          yield* library.activate(account);
          expect(
            yield* Effect.flip(
              library.acknowledgeAccountParagraphNote(account, {
                receipt: receipt(switched),
                outcome: created(),
              }),
            ),
          ).toMatchObject({ _tag: "Library.NoteReconciliationRequired" });
          return yield* prepare();
        }).pipe(Effect.provide(fixture.layer));
        yield* Effect.gen(function* () {
          const library = yield* ReadingLibrary;
          yield* library.activate(account);
          expect(
            yield* Effect.flip(
              library.acknowledgeAccountParagraphNote(account, {
                receipt: receipt(old),
                outcome: created(),
              }),
            ),
          ).toMatchObject({ _tag: "Library.NoteReconciliationRequired" });
          expect((yield* fixture.story()).sync?.noteKeys?.["0"]).toBe(key);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "checkpoints a retry Update before returning and chains its own receipt",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeNoteFixture();
        yield* Effect.gen(function* () {
          const library = yield* ReadingLibrary;
          yield* library.activate(account);
          yield* library.prepareAccountParagraphNote(
            account,
            prepareInput(yield* library.openAccount(account, storyId)),
          );
          yield* library.saveAccountNote(account, {
            ...prepareInput(yield* library.openAccount(account, storyId)),
            text: "AB",
          });
          const retry = yield* library.prepareAccountParagraphNote(
            account,
            prepareInput(yield* library.openAccount(account, storyId)),
          );
          const entered = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          const returned = yield* Ref.make(false);
          fixture.pause(
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
            ),
          );
          const acknowledging = yield* library
            .acknowledgeAccountParagraphNote(account, {
              receipt: receipt(retry),
              outcome: created(),
            })
            .pipe(
              Effect.tap(() => Ref.set(returned, true)),
              Effect.forkChild,
            );
          yield* Deferred.await(entered);
          expect((yield* fixture.story()).sync?.noteIDs).toEqual({});
          expect(yield* Ref.get(returned)).toBe(false);
          yield* Deferred.succeed(release, undefined);
          const update = yield* Fiber.join(acknowledging);
          expect(update.action).toEqual({
            _tag: "Update",
            noteId: "note",
            words: "AB",
            content: "<p>AB</p>",
          });
          expect(yield* fixture.story()).toMatchObject({
            sync: {
              notes: { "0": "A" },
              sendingNotes: { "0": "AB" },
              noteKeys: {},
            },
          });
          const settled = yield* library.acknowledgeAccountParagraphNote(
            account,
            {
              receipt: receipt(update),
              outcome: { _tag: "Updated" },
            },
          );
          expect(settled.action._tag).toBe("Settled");
          expect((yield* fixture.story()).sync?.notes).toEqual({ "0": "AB" });
        }).pipe(Effect.provide(fixture.layer));
      }),
  );
});
