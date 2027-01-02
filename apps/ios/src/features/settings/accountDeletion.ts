import { Effect, Option, Schema } from "effect";
import { Command } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { Downloads } from "../../downloads/Downloads";
import { Message } from "./settingsMessage";

export const deletionWord = "DELETE";

const succeeded = <E>(effect: Effect.Effect<void, E>) =>
  effect.pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );

export class DeleteAccount extends Command.Service<DeleteAccount>()(
  "Settings.deleteAccount",
  {
    args: {
      account: Schema.NullOr(Schema.String),
      confirmation: Schema.String,
    },
    success: Schema.Union([
      Message.cases.Deleted,
      Message.cases.DeleteFailed,
      Message.cases.Recheck,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AccountApi;
      const downloads = yield* Downloads;
      return ({ account, confirmation }) =>
        Effect.gen(function* () {
          if ((yield* api.account) !== account) return Message.Recheck();
          const owner = yield* downloads.owner.pipe(
            Effect.orElseSucceed(() => Option.none()),
          );
          const refused = yield* api
            .mutation("account:deleteMine", { confirmation }, Schema.String)
            .pipe(
              Effect.as(null),
              Effect.catch((error) =>
                Effect.succeed(
                  error.reason === "refused"
                    ? error.message
                    : "Couldn’t delete your account. Try again.",
                ),
              ),
            );
          if (refused !== null) {
            return Message.DeleteFailed({ message: refused });
          }
          if (Option.isSome(owner)) yield* downloads.markDeleted(owner.value);
          const signedOut = yield* succeeded(api.signOut);
          const forgotten =
            Option.isSome(owner) &&
            (yield* succeeded(downloads.forget(owner.value)));
          const removed = signedOut && forgotten;
          return Message.Deleted({ removed });
        });
    }),
  );
}
