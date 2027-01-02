import { Effect, Layer, Option, Stream } from "effect";
import { accountKey } from "../account/AccountApi";
import { DocumentUpload } from "../library/DocumentUpload";
import { clearNarrator } from "../playback/ListenCommands";
import { AccountSessionHost } from "./AccountSessionHost";

export const AccountCleanupLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const host = yield* AccountSessionHost;
    const uploads = yield* DocumentUpload;
    const pull = yield* Stream.toPull(host.changes);
    const initial = yield* host.currentBinding;
    let signedIn: string | null = null;

    const accounts = Stream.concat(
      Stream.make(initial),
      Stream.fromPull(Effect.succeed(pull)),
    ).pipe(
      Stream.switchMap(
        Option.match({
          onNone: () => Stream.make(null),
          onSome: ({ id }) =>
            Stream.unwrap(
              Effect.gen(function* () {
                const session = yield* host.sessionFor(id);
                const events = yield* Stream.toPull(session.changes);
                const state = yield* session.currentState;
                return Stream.concat(
                  Stream.make(state),
                  Stream.fromPull(Effect.succeed(events)).pipe(
                    Stream.flatMap((event) =>
                      event._tag === "StateChanged"
                        ? Stream.make(event.state)
                        : Stream.empty,
                    ),
                  ),
                );
              }).pipe(Effect.orElseSucceed(() => Stream.empty)),
            ).pipe(
              Stream.filter(
                (state) =>
                  state._tag !== "Authenticating" &&
                  state._tag !== "LocallyUnlockedOffline",
              ),
              Stream.map((state) => accountKey(id, state)),
            ),
        }),
      ),
    );

    yield* accounts.pipe(
      Stream.runForEach((next) => {
        const previous = signedIn;
        signedIn = next;
        return previous === null || previous === next
          ? Effect.void
          : Effect.andThen(uploads.cancel, clearNarrator);
      }),
      Effect.forkScoped,
    );
  }),
);
