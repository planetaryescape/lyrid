import { Effect, Option, Stream } from "effect";
import { Subscription } from "effect/ui";
import { accountKey } from "../account/AccountApi";
import type { AuthState } from "../auth/AuthModels";
import { AccountSessionHost } from "./AccountSessionHost";

export interface AccountChange {
  readonly account: string | null;
  readonly bound: boolean;
}

const accountEvents = (
  id: number,
  state: AuthState,
): Stream.Stream<AccountChange> => {
  if (state._tag === "Authenticated" || state._tag === "RenewalNeeded") {
    return Stream.make({ account: accountKey(id, state), bound: true });
  }
  if (state._tag === "SignedOut" && state.reason !== "initial") {
    return Stream.make({ account: null, bound: true });
  }
  return Stream.empty;
};

export function watchAccountKey<Msg>(
  key: string,
  map: (change: AccountChange) => Msg,
): Subscription.Subscription<Msg, AccountSessionHost> {
  return Subscription.make(
    key,
    Stream.unwrap(
      Effect.gen(function* () {
        const host = yield* AccountSessionHost;
        const pull = yield* Stream.toPull(host.changes);
        const initial = yield* host.currentBinding;
        return Stream.concat(
          Stream.make(initial),
          Stream.fromPull(Effect.succeed(pull)),
        );
      }),
    ).pipe(
      Stream.switchMap(
        Option.match({
          onNone: () =>
            Stream.make({
              account: null,
              bound: false,
            } satisfies AccountChange),
          onSome: ({ id }) =>
            Stream.unwrap(
              Effect.gen(function* () {
                const host = yield* AccountSessionHost;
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
              }).pipe(
                Effect.orElseSucceed(
                  (): Stream.Stream<AuthState> => Stream.empty,
                ),
              ),
            ).pipe(
              Stream.flatMap((state: AuthState) => accountEvents(id, state)),
            ),
        }),
      ),
      Stream.map((change) => map(change)),
    ),
  );
}
