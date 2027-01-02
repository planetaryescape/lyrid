import { Effect, Schema } from "effect";
import { Command } from "effect/ui";
import { AccountApi, type AccountApiError } from "../../account/AccountApi";
import { fetchSnapshot } from "./settingsCommands";
import { Message } from "./settingsMessage";

const Started = Schema.Struct({ url: Schema.String });
const Disconnected = Schema.Struct({ revoked: Schema.Boolean });

const failure = (error: AccountApiError, fallback: string) =>
  Message.ChatGptFailed({
    message: error.reason === "failed" ? fallback : error.message,
  });

export class ConnectChatGpt extends Command.Service<ConnectChatGpt>()(
  "Settings.connectChatGpt",
  {
    args: { consent: Schema.Boolean },
    success: Schema.Union([
      Message.cases.ChatGptStarted,
      Message.cases.ChatGptFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ consent }) =>
          api
            .action(
              "chatgpt:start",
              { allowProcessing: true, consent },
              Started,
            )
            .pipe(
              Effect.map(({ url }) => Message.ChatGptStarted({ url })),
              Effect.catch((error) =>
                Effect.succeed(
                  failure(error, "Couldn’t start ChatGPT sign-in. Try again."),
                ),
              ),
            ),
    ),
  );
}

export class DisconnectChatGpt extends Command.Service<DisconnectChatGpt>()(
  "Settings.disconnectChatGpt",
  {
    args: {},
    success: Schema.Union([
      Message.cases.ChatGptDisconnected,
      Message.cases.ChatGptFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        Effect.gen(function* () {
          const { revoked } = yield* api.action(
            "chatgpt:disconnect",
            {},
            Disconnected,
          );
          const snapshot = yield* fetchSnapshot(api);
          return Message.ChatGptDisconnected({ snapshot, revoked });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(failure(error, "Couldn’t disconnect ChatGPT.")),
          ),
        ),
    ),
  );
}

export class ResumeChatGpt extends Command.Service<ResumeChatGpt>()(
  "Settings.resumeChatGpt",
  {
    args: {},
    success: Schema.Union([
      Message.cases.ChatGptUpdated,
      Message.cases.ChatGptFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api.mutation("chatgpt:resumeUsage", {}, Schema.Null).pipe(
          Effect.andThen(fetchSnapshot(api)),
          Effect.map((snapshot) =>
            Message.ChatGptUpdated({ snapshot, notice: null }),
          ),
          Effect.catch((error) =>
            Effect.succeed(
              failure(error, "Couldn’t resume your plan. Try again."),
            ),
          ),
        ),
    ),
  );
}

export class RefreshChatGptModels extends Command.Service<RefreshChatGptModels>()(
  "Settings.refreshChatGptModels",
  {
    args: {},
    success: Schema.Union([
      Message.cases.ChatGptUpdated,
      Message.cases.ChatGptFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api.action("chatgpt:refreshModels", {}, Schema.Finite).pipe(
          Effect.flatMap((count) =>
            fetchSnapshot(api).pipe(
              Effect.map((snapshot) =>
                Message.ChatGptUpdated({
                  snapshot,
                  notice:
                    count > 0
                      ? `Updated. ${count} ${count === 1 ? "model" : "models"} available.`
                      : "Your plan didn’t return any models.",
                }),
              ),
            ),
          ),
          Effect.catch((error) =>
            Effect.succeed(
              failure(error, "Couldn’t refresh ChatGPT models. Try again."),
            ),
          ),
        ),
    ),
  );
}
