import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import { ReadingLibrary } from "../src/library/ReadingLibrary";
import {
  account,
  other,
  storyId,
  key,
  nextKey,
  row,
  prepareInput,
  receipt,
  created,
  makeNoteFixture,
} from "./fixtures/NoteAcknowledgements";

describe("account paragraph acknowledgement races", () => {
  it.effect(
    "requires reconciliation rather than rotating a create back to its existing key",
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
          const retry = yield* library.prepareAccountParagraphNote(
            account,
            prepareInput(yield* library.openAccount(account, storyId)),
          );
          const before = fixture.commits.length;
          expect(
            yield* Effect.flip(
              library.acknowledgeAccountParagraphNote(account, {
                receipt: receipt(retry),
                outcome: { ...created("<p>Foreign writing</p>"), nextKey: key },
              }),
            ),
          ).toMatchObject({ _tag: "Library.NoteReconciliationRequired" });
          expect(fixture.commits).toHaveLength(before);
          expect((yield* fixture.story()).sync?.noteKeys?.["0"]).toBe(key);
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "refuses a callback queued behind an identical preparation checkpoint",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeNoteFixture();
        yield* Effect.gen(function* () {
          const library = yield* ReadingLibrary;
          yield* library.activate(account);
          const first = yield* library.prepareAccountParagraphNote(
            account,
            prepareInput(yield* library.openAccount(account, storyId)),
          );
          const input = prepareInput(
            yield* library.openAccount(account, storyId),
          );
          const entered = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          fixture.pause(
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
            ),
          );
          const preparing = yield* library
            .prepareAccountParagraphNote(account, input)
            .pipe(Effect.forkChild);
          yield* Deferred.await(entered);
          const acknowledging = yield* library
            .acknowledgeAccountParagraphNote(account, {
              receipt: receipt(first),
              outcome: created(),
            })
            .pipe(Effect.result, Effect.forkChild);
          yield* Deferred.succeed(release, undefined);
          const current = yield* Fiber.join(preparing);
          expect(yield* Fiber.join(acknowledging)).toMatchObject({
            _tag: "Failure",
            failure: { _tag: "Library.NoteReconciliationRequired" },
          });
          expect(fixture.commits).toHaveLength(2);
          expect(
            (yield* library.acknowledgeAccountParagraphNote(account, {
              receipt: receipt(current),
              outcome: created(),
            })).action._tag,
          ).toBe("Settled");
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "withholds an acknowledgement and queued duplicate after switching away and back during commit",
    () =>
      Effect.gen(function* () {
        const fixture = yield* makeNoteFixture();
        yield* Effect.gen(function* () {
          const library = yield* ReadingLibrary;
          yield* library.activate(account);
          const first = yield* library.prepareAccountParagraphNote(
            account,
            prepareInput(yield* library.openAccount(account, storyId)),
          );
          const entered = yield* Deferred.make<void>();
          const release = yield* Deferred.make<void>();
          fixture.pause(
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
            ),
          );
          const input = { receipt: receipt(first), outcome: created() };
          const acknowledging = yield* library
            .acknowledgeAccountParagraphNote(account, input)
            .pipe(Effect.result, Effect.forkChild);
          yield* Deferred.await(entered);
          const duplicate = yield* library
            .acknowledgeAccountParagraphNote(account, input)
            .pipe(Effect.result, Effect.forkChild);
          yield* Effect.yieldNow;
          yield* library.activate(other);
          yield* library.activate(account);
          yield* Deferred.succeed(release, undefined);
          expect(yield* Fiber.join(acknowledging)).toMatchObject({
            _tag: "Failure",
            failure: { reason: "stale_commit" },
          });
          expect(yield* Fiber.join(duplicate)).toMatchObject({
            _tag: "Failure",
            failure: { reason: "stale_commit" },
          });
          expect(fixture.commits).toHaveLength(2);
          expect((yield* fixture.story()).sync).toMatchObject({
            noteIDs: { "0": "note" },
            sendingNotes: {},
            noteKeys: {},
          });
        }).pipe(Effect.provide(fixture.layer));
      }),
  );

  it.effect(
    "persists a separate create without consuming a reply or retaining restricted quotes",
    () =>
      Effect.gen(function* () {
        for (const conflict of [false, true]) {
          const fixture = yield* makeNoteFixture();
          yield* Effect.gen(function* () {
            const library = yield* ReadingLibrary;
            yield* library.activate(account);
            const reply = {
              ...row("A", "reply"),
              annotationId: "annotation",
              selectedText: "Restricted quote not in this story",
            };
            yield* library.prepareAccountParagraphNote(
              account,
              prepareInput(yield* library.openAccount(account, storyId), [
                reply,
              ]),
            );
            const retry = yield* library.prepareAccountParagraphNote(
              account,
              prepareInput(yield* library.openAccount(account, storyId), [
                reply,
              ]),
            );
            const replacement = yield* library.acknowledgeAccountParagraphNote(
              account,
              {
                receipt: receipt(retry),
                outcome: created(
                  "<p>Foreign writing</p>",
                  conflict ? "reply" : "foreign",
                ),
              },
            );
            expect(replacement.action).toMatchObject({
              _tag: "Create",
              clientKey: nextKey.toUpperCase(),
              words: "A",
              retry: false,
            });
            expect("story" in replacement.action).toBe(false);
            expect("rows" in replacement.action).toBe(false);
            const stored = yield* fixture.story();
            expect(stored.sync).toMatchObject({
              noteIDs: {},
              sendingNotes: { "0": "A" },
              noteKeys: { "0": nextKey },
              noteTries: { "0": ["A"] },
              noteRows: [
                { _id: "reply", selectedText: "", annotationId: "annotation" },
              ],
            });
            expect(
              (yield* library.acknowledgeAccountParagraphNote(account, {
                receipt: receipt(replacement),
                outcome: created("<p>A</p>", "own"),
              })).action._tag,
            ).toBe("Settled");
            expect((yield* fixture.story()).sync?.noteRows).toEqual(
              stored.sync?.noteRows,
            );
            for (const original of fixture.originals.slice(1)) {
              expect(fixture.rows.get(original.id)).toEqual(original);
            }
          }).pipe(Effect.provide(fixture.layer));
        }
      }),
  );

  it.effect(
    "returns no action after a competing write or a lost local commit reply",
    () =>
      Effect.gen(function* () {
        for (const failure of ["competing", "lost"]) {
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
            if (failure === "competing")
              yield* fixture.replace(yield* fixture.story());
            else fixture.loseReply();
            const input = { receipt: receipt(retry), outcome: created() };
            expect(
              yield* Effect.flip(
                library.acknowledgeAccountParagraphNote(account, input),
              ),
            ).toMatchObject({
              reason: failure === "competing" ? "stale_commit" : "unavailable",
            });
            expect(
              (yield* library.openAccount(account, storyId).pipe(Effect.result))
                ._tag,
            ).toBe("Failure");
            yield* library.reload;
            const commits = fixture.commits.length;
            expect(
              yield* Effect.flip(
                library.acknowledgeAccountParagraphNote(account, input),
              ),
            ).toMatchObject({
              _tag: "Library.NoteReconciliationRequired",
            });
            expect(fixture.commits).toHaveLength(commits);
            const recovered = yield* library.prepareAccountParagraphNote(
              account,
              prepareInput(
                yield* library.openAccount(account, storyId),
                failure === "lost" ? [row("A")] : [],
              ),
            );
            expect(recovered.action).toMatchObject(
              failure === "lost"
                ? { _tag: "Update", words: "AB", noteId: "note" }
                : { _tag: "Create", clientKey: key.toUpperCase(), retry: true },
            );
          }).pipe(Effect.provide(fixture.layer));
        }
      }),
  );

  it.effect(
    "finishes an interrupted checkpoint without delivering its next action",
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
            .pipe(Effect.forkChild);
          yield* Deferred.await(entered);
          const interrupting = yield* Fiber.interrupt(acknowledging).pipe(
            Effect.forkChild,
          );
          yield* Effect.yieldNow;
          yield* Deferred.succeed(release, undefined);
          yield* Fiber.join(interrupting);
          expect((yield* Fiber.await(acknowledging))._tag).toBe("Failure");
          expect((yield* fixture.story()).sync).toMatchObject({
            notes: { "0": "A" },
            noteIDs: { "0": "note" },
            sendingNotes: { "0": "AB" },
          });
          yield* library.reload;
          const recovered = yield* library.prepareAccountParagraphNote(
            account,
            prepareInput(yield* library.openAccount(account, storyId), [
              row("A"),
            ]),
          );
          expect(recovered.action).toMatchObject({
            _tag: "Update",
            words: "AB",
            noteId: "note",
          });
        }).pipe(Effect.provide(fixture.layer));
      }),
  );
});
