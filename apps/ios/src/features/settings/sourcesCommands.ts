import { Effect, Redacted, Schema } from "effect";
import { Command } from "effect/ui";
import { AccountApi, AccountApiError } from "../../account/AccountApi";
import {
  AddOutcome,
  FeedCheck,
  FeedEntry,
  FeedPreview,
  FeedSubscription,
  FeedSuggestion,
  Message,
  ReadwiseConnectedReply,
  ReadwiseStatus,
  RemovalChoice,
} from "./sourcesModel";
import { nextOpmlBatch } from "./sourcesOpml";

const accountChanged = new AccountApiError({
  reason: "failed",
  message: "Your account changed. Try again.",
});

const fetchSources = (api: typeof AccountApi.Service) =>
  Effect.gen(function* () {
    const account = yield* api.account;
    const [origin, feeds, check, suggestions, readwise] = yield* Effect.all(
      [
        api.origin,
        api.query("feeds:list", {}, Schema.Array(FeedSubscription)),
        api.query("feedPolling:status", {}, Schema.NullOr(FeedCheck)),
        api.query("feedSuggestions:list", {}, Schema.Array(FeedSuggestion)),
        api.query("readwise:status", {}, ReadwiseStatus),
      ],
      { concurrency: "unbounded" },
    );
    if ((yield* api.account) !== account) return yield* accountChanged;
    return {
      account,
      origin,
      feeds,
      check,
      suggestions,
      readwise,
      loadedAt: Date.now(),
    };
  });

export class Start extends Command.Service<Start>()("Sources.start", {
  success: Message.cases.Started,
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        Effect.gen(function* () {
          const status = yield* api.start;
          const account = yield* api.account;
          return Message.Started({ status, account });
        }),
    ),
  );
}

export class LoadSources extends Command.Service<LoadSources>()(
  "Sources.load",
  {
    success: Schema.Union([Message.cases.Loaded, Message.cases.LoadFailed]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        fetchSources(api).pipe(
          Effect.match({
            onSuccess: (snapshot) => Message.Loaded({ snapshot }),
            onFailure: ({ message }) => Message.LoadFailed({ message }),
          }),
        ),
    ),
  );
}

export class AddFeed extends Command.Service<AddFeed>()("Sources.addFeed", {
  args: { url: Schema.String, title: Schema.String },
  success: Schema.Union([Message.cases.FeedAdded, Message.cases.ActionFailed]),
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ url, title }) =>
          Effect.gen(function* () {
            const outcomes = yield* api.mutation(
              "feeds:addBatch",
              { entries: [{ url, title }] },
              Schema.Array(AddOutcome),
            );
            const result = outcomes[0];
            if (!result) {
              return Message.ActionFailed({
                message:
                  "Couldn't add this feed. Check the URL and your subscriptions.",
              });
            }
            const snapshot = yield* fetchSources(api);
            if (result.status === "duplicate") {
              return Message.FeedAdded({
                notice: "You already subscribe to this feed.",
                cleared: false,
                snapshot,
              });
            }
            if (result.status === "invalid") {
              return Message.ActionFailed({
                message: result.message ?? "Check the feed URL.",
              });
            }
            return Message.FeedAdded({
              notice: `Subscribed to ${title}.`,
              cleared: true,
              snapshot,
            });
          }).pipe(
            Effect.catch(({ message }) =>
              Effect.succeed(Message.ActionFailed({ message })),
            ),
          ),
    ),
  );
}

export class ImportOpml extends Command.Service<ImportOpml>()(
  "Sources.importOpml",
  {
    args: { entries: Schema.Array(FeedEntry), start: Schema.Finite },
    success: Message.cases.OpmlResult,
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ entries, start }) =>
          Effect.gen(function* () {
            const outcomes: Array<AddOutcome> = [];
            let message: string | null = null;
            while (start + outcomes.length < entries.length) {
              const step = nextOpmlBatch(entries, start + outcomes.length);
              if (step.kind === "done") break;
              if (step.kind === "oversized") {
                outcomes.push({
                  status: "invalid",
                  url: step.entry.url,
                  message: "Feed details exceed 32 KiB.",
                });
                continue;
              }
              const results = yield* api
                .mutation(
                  "feeds:addBatch",
                  { entries: [...step.entries] },
                  Schema.Array(AddOutcome),
                )
                .pipe(
                  Effect.match({
                    onSuccess: (value) => value,
                    onFailure: () => null,
                  }),
                );
              if (results === null) {
                message =
                  "Import stopped. Resume to continue from the last confirmed batch.";
                break;
              }
              if (
                results.length !== step.entries.length ||
                results.some(
                  (result, index) => result.url !== step.entries[index]?.url,
                )
              ) {
                message = "Lyrid did not confirm every feed in this batch.";
                break;
              }
              outcomes.push(...results);
            }
            const snapshot = yield* fetchSources(api).pipe(
              Effect.orElseSucceed(() => null),
            );
            const account = yield* api.account.pipe(
              Effect.orElseSucceed(() => null),
            );
            return Message.OpmlResult({
              account,
              outcomes,
              message,
              snapshot,
            });
          }),
    ),
  );
}

export class CheckFeeds extends Command.Service<CheckFeeds>()(
  "Sources.checkNow",
  {
    success: Schema.Union([
      Message.cases.CheckStarted,
      Message.cases.ActionFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        Effect.gen(function* () {
          const requestedRun = yield* api.action(
            "feeds:pollNow",
            {},
            Schema.NullOr(Schema.Finite),
          );
          const snapshot = yield* fetchSources(api);
          return Message.CheckStarted({ requestedRun, snapshot });
        }).pipe(
          Effect.catch(({ message }) =>
            Effect.succeed(Message.ActionFailed({ message })),
          ),
        ),
    ),
  );
}

export class ToggleFeed extends Command.Service<ToggleFeed>()(
  "Sources.toggleFeed",
  {
    args: { feedId: Schema.String, title: Schema.String },
    success: Schema.Union([
      Message.cases.FeedToggled,
      Message.cases.ActionFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ feedId, title }) =>
          api.mutation("feeds:toggleActive", { feedId }, Schema.Null).pipe(
            Effect.andThen(fetchSources(api)),
            Effect.match({
              onSuccess: (snapshot) => Message.FeedToggled({ snapshot }),
              onFailure: () =>
                Message.ActionFailed({
                  message: `Couldn't confirm the change to ${title}. Check its state here, then try again.`,
                }),
            }),
          ),
    ),
  );
}

export class KeepSuggestion extends Command.Service<KeepSuggestion>()(
  "Sources.keepSuggestion",
  {
    args: { feedId: Schema.String, title: Schema.String },
    success: Schema.Union([
      Message.cases.SuggestionKept,
      Message.cases.ActionFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ feedId, title }) =>
          api.mutation("feedSuggestions:keep", { feedId }, Schema.Null).pipe(
            Effect.andThen(fetchSources(api)),
            Effect.match({
              onSuccess: (snapshot) =>
                Message.SuggestionKept({
                  notice: `We won't ask about ${title} again for 90 days.`,
                  snapshot,
                }),
              onFailure: () =>
                Message.ActionFailed({
                  message: "Couldn't dismiss this suggestion. Try again.",
                }),
            }),
          ),
    ),
  );
}

export class LoadRemovalPreview extends Command.Service<LoadRemovalPreview>()(
  "Sources.removalPreview",
  {
    args: { feedId: Schema.String },
    success: Schema.Union([
      Message.cases.RemovalPreviewLoaded,
      Message.cases.RemovalPreviewFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ feedId }) =>
          api
            .query(
              "feeds:removalPreview",
              { feedId },
              Schema.NullOr(FeedPreview),
            )
            .pipe(
              Effect.match({
                onSuccess: (preview) =>
                  preview === null
                    ? Message.RemovalPreviewFailed({
                        message: "Couldn't count articles. Try again.",
                      })
                    : Message.RemovalPreviewLoaded({ preview }),
                onFailure: ({ message }) =>
                  Message.RemovalPreviewFailed({ message }),
              }),
            ),
    ),
  );
}

export class RemoveFeed extends Command.Service<RemoveFeed>()(
  "Sources.removeFeed",
  {
    args: {
      feedId: Schema.String,
      title: Schema.String,
      choice: RemovalChoice,
    },
    success: Schema.Union([
      Message.cases.FeedRemoved,
      Message.cases.RemoveFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ feedId, title, choice }) =>
          api
            .mutation("feeds:remove", { feedId, articles: choice }, Schema.Null)
            .pipe(
              Effect.andThen(fetchSources(api)),
              Effect.match({
                onSuccess: (snapshot) =>
                  Message.FeedRemoved({
                    notice:
                      choice === "keep"
                        ? `Unsubscribed from ${title}.`
                        : `Unsubscribed from ${title}. Removing articles...`,
                    snapshot,
                  }),
                onFailure: () =>
                  Message.RemoveFailed({
                    message:
                      "Couldn't confirm removal. Check your sources before trying again.",
                  }),
              }),
            ),
    ),
  );
}

export class ConnectReadwise extends Command.Service<ConnectReadwise>()(
  "Sources.connectReadwise",
  {
    args: { token: Schema.Redacted(Schema.String) },
    success: Schema.Union([
      Message.cases.ReadwiseConnected,
      Message.cases.ActionFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ token }) =>
          api
            .action(
              "readwise:connect",
              { token: Redacted.value(token) },
              ReadwiseConnectedReply,
            )
            .pipe(
              Effect.andThen(fetchSources(api)),
              Effect.match({
                onSuccess: (snapshot) =>
                  Message.ReadwiseConnected({
                    notice: "Readwise connected. Your first sync is starting.",
                    snapshot,
                  }),
                onFailure: ({ message }) => Message.ActionFailed({ message }),
              }),
            ),
    ),
  );
}

export class SyncReadwise extends Command.Service<SyncReadwise>()(
  "Sources.syncReadwise",
  {
    success: Schema.Union([
      Message.cases.ReadwiseSynced,
      Message.cases.ActionFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api.action("readwise:syncNow", {}, Schema.Null).pipe(
          Effect.andThen(fetchSources(api)),
          Effect.match({
            onSuccess: (snapshot) =>
              Message.ReadwiseSynced({
                notice: "Readwise sync requested.",
                snapshot,
              }),
            onFailure: ({ message }) => Message.ActionFailed({ message }),
          }),
        ),
    ),
  );
}

export class DisconnectReadwise extends Command.Service<DisconnectReadwise>()(
  "Sources.disconnectReadwise",
  {
    success: Schema.Union([
      Message.cases.ReadwiseDisconnected,
      Message.cases.ActionFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api.mutation("readwise:disconnect", {}, Schema.Null).pipe(
          Effect.andThen(fetchSources(api)),
          Effect.match({
            onSuccess: (snapshot) =>
              Message.ReadwiseDisconnected({
                notice: "Readwise disconnected.",
                snapshot,
              }),
            onFailure: ({ message }) => Message.ActionFailed({ message }),
          }),
        ),
    ),
  );
}
