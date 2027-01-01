import { Native } from "@effect/ui-native";
import { Effect, Layer, Redacted, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import {
  AccountApi,
  AccountApiError,
  AccountStatus,
} from "../../account/AccountApi";
import { watchActiveAccount } from "../../app/AccountSessionHost";
import { AppRoute } from "../../app/Routes";
import {
  alert,
  body,
  button,
  caption,
  colors,
  heading,
  inputStyle,
  page,
  scrollBody,
  section,
} from "../kit";
import { card, choiceRow, confirmBox, formatAgo } from "./settingsUi";

const FeedSubscription = Schema.Struct({
  _id: Schema.String,
  title: Schema.String,
  url: Schema.String,
  isActive: Schema.Boolean,
  lastFetchedAt: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  checkingSince: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  articleCount: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  checkRun: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  lastError: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const FeedCheck = Schema.Struct({
  active: Schema.Boolean,
  deadline: Schema.Finite,
  processed: Schema.Finite,
  run: Schema.Finite,
  total: Schema.NullOr(Schema.Finite),
});

const FeedSuggestion = Schema.Struct({
  feedId: Schema.String,
  offered: Schema.Finite,
  opened: Schema.Finite,
});

const ReadwiseProgress = Schema.Struct({
  active: Schema.Boolean,
  backfilling: Schema.Boolean,
  phase: Schema.String,
  scanned: Schema.Finite,
  imported: Schema.Finite,
  skipped: Schema.Finite,
});

const ReadwiseStatus = Schema.Struct({
  connected: Schema.Boolean,
  unavailable: Schema.optionalKey(Schema.Boolean),
  source: Schema.NullOr(Schema.String),
  last4: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  checkedAt: Schema.NullOr(Schema.Finite),
  syncedAt: Schema.NullOr(Schema.Finite),
  pendingAnnotations: Schema.NullOr(Schema.Finite),
  progress: Schema.NullOr(ReadwiseProgress),
});

const SourcesSnapshot = Schema.Struct({
  account: Schema.NullOr(Schema.String),
  feeds: Schema.Array(FeedSubscription),
  check: Schema.NullOr(FeedCheck),
  suggestions: Schema.Array(FeedSuggestion),
  readwise: ReadwiseStatus,
  loadedAt: Schema.Finite,
});

const AddOutcome = Schema.Struct({
  status: Schema.Literals(["created", "duplicate", "invalid"]),
  url: Schema.String,
  message: Schema.optionalKey(Schema.String),
});

const RemovalChoice = Schema.Literals(["keep", "unread", "all"]);

const FeedPreview = Schema.Struct({
  total: Schema.Finite,
  unread: Schema.Finite,
  unreadInReader: Schema.Finite,
  unreadShared: Schema.optionalKey(Schema.Finite),
  all: Schema.Finite,
  allInReader: Schema.Finite,
  allShared: Schema.optionalKey(Schema.Finite),
  partial: Schema.Boolean,
});

const ReadwiseConnectedReply = Schema.Struct({
  last4: Schema.String,
});

const removalChoices: ReadonlyArray<{
  readonly value: typeof RemovalChoice.Type;
  readonly title: string;
}> = [
  { value: "keep", title: "Keep all articles" },
  { value: "unread", title: "Remove unopened articles" },
  { value: "all", title: "Remove all without highlights or notes" },
];

const Message = UiSchema.TaggedEnum({
  Back: {},
  OpenServer: {},
  OpenSignIn: {},
  Started: { status: AccountStatus, account: Schema.NullOr(Schema.String) },
  BindingChanged: { binding: Schema.NullOr(Schema.Finite) },
  Recheck: {},
  Loaded: { snapshot: SourcesSnapshot },
  LoadFailed: { message: Schema.String },
  Refresh: {},
  UrlChanged: { value: Schema.String },
  AddFeed: {},
  FeedAdded: {
    notice: Schema.String,
    cleared: Schema.Boolean,
    snapshot: SourcesSnapshot,
  },
  ActionFailed: { message: Schema.String },
  CheckNow: {},
  CheckStarted: {
    requestedRun: Schema.NullOr(Schema.Finite),
    snapshot: SourcesSnapshot,
  },
  ToggleFeed: { feedId: Schema.String, title: Schema.String },
  FeedToggled: { snapshot: SourcesSnapshot },
  KeepSuggestion: { feedId: Schema.String, title: Schema.String },
  SuggestionKept: { notice: Schema.String, snapshot: SourcesSnapshot },
  OpenRemoval: { feedId: Schema.String },
  CancelRemoval: {},
  RetryRemovalPreview: {},
  RemovalPreviewLoaded: { preview: FeedPreview },
  RemovalPreviewFailed: { message: Schema.String },
  SelectRemovalChoice: { choice: RemovalChoice },
  ConfirmRemoval: {},
  FeedRemoved: { notice: Schema.String, snapshot: SourcesSnapshot },
  RemoveFailed: { message: Schema.String },
  ReadwiseTokenChanged: { value: Schema.Redacted(Schema.String) },
  ConnectReadwise: {},
  ReadwiseConnected: { notice: Schema.String, snapshot: SourcesSnapshot },
  SyncReadwise: {},
  ReadwiseSynced: { notice: Schema.String, snapshot: SourcesSnapshot },
  AskDisconnectReadwise: {},
  CancelDisconnectReadwise: {},
  ConfirmDisconnectReadwise: {},
  ReadwiseDisconnected: { notice: Schema.String, snapshot: SourcesSnapshot },
});

const accountChanged = new AccountApiError({
  reason: "failed",
  message: "Your account changed. Try again.",
});

const fetchSources = (api: typeof AccountApi.Service) =>
  Effect.gen(function* () {
    const account = yield* api.account;
    const [feeds, check, suggestions, readwise] = yield* Effect.all(
      [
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
      feeds,
      check,
      suggestions,
      readwise,
      loadedAt: Date.now(),
    };
  });

class Start extends Command.Service<Start>()("Sources.start", {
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

class LoadSources extends Command.Service<LoadSources>()("Sources.load", {
  success: Schema.Union([Message.cases.Loaded, Message.cases.LoadFailed]),
  mode: "switch",
}) {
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

class AddFeed extends Command.Service<AddFeed>()("Sources.addFeed", {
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

class CheckFeeds extends Command.Service<CheckFeeds>()("Sources.checkNow", {
  success: Schema.Union([
    Message.cases.CheckStarted,
    Message.cases.ActionFailed,
  ]),
  mode: "queue",
}) {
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

class ToggleFeed extends Command.Service<ToggleFeed>()("Sources.toggleFeed", {
  args: { feedId: Schema.String, title: Schema.String },
  success: Schema.Union([
    Message.cases.FeedToggled,
    Message.cases.ActionFailed,
  ]),
  mode: "queue",
}) {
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

class KeepSuggestion extends Command.Service<KeepSuggestion>()(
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

class LoadRemovalPreview extends Command.Service<LoadRemovalPreview>()(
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

class RemoveFeed extends Command.Service<RemoveFeed>()("Sources.removeFeed", {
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
}) {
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

class ConnectReadwise extends Command.Service<ConnectReadwise>()(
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

class SyncReadwise extends Command.Service<SyncReadwise>()(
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

class DisconnectReadwise extends Command.Service<DisconnectReadwise>()(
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

function parseFeedEntry(
  raw: string,
): { readonly url: string; readonly title: string } | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.username.length > 0 ||
      parsed.password.length > 0 ||
      parsed.hostname.length === 0
    ) {
      return null;
    }
    parsed.hash = "";
    const title = parsed.hostname.replace(/^www\./, "");
    return { url: parsed.href, title };
  } catch {
    return null;
  }
}

function hostOf(raw: string): string | null {
  try {
    return new URL(raw).hostname;
  } catch {
    return null;
  }
}

function feedTrouble(lastError: string | null | undefined): string | null {
  if (!lastError) return null;
  if (lastError.includes("404") || lastError.includes("410")) {
    return "This feed is no longer at this address. Find its new address, or unsubscribe.";
  }
  if (
    lastError.includes("401") ||
    lastError.includes("403") ||
    lastError.includes("429")
  ) {
    return "The site refused the last check. Lyrid tries again later.";
  }
  return "The last check didn't finish. Lyrid tries again later.";
}

function isReadwiseRefused(error: string | null): boolean {
  if (error === null) return false;
  const lower = error.toLowerCase();
  return (
    lower.includes("401") ||
    lower.includes("403") ||
    lower.includes("token") ||
    lower.includes("unauthor")
  );
}

function readwiseTrouble(error: string | null): string | null {
  if (error === null) return null;
  return isReadwiseRefused(error)
    ? "Readwise no longer accepts your token. Connect again with a new one."
    : "The last sync stopped before the end. Your articles are safe.";
}

function isCheckingNow(
  snapshot: typeof SourcesSnapshot.Type | null,
  requestedRun: number | null,
): boolean {
  if (snapshot === null) return false;
  if (requestedRun !== null && requestedRun > (snapshot.check?.run ?? 0)) {
    return true;
  }
  if (snapshot.check !== null) {
    return snapshot.check.active && snapshot.check.deadline > snapshot.loadedAt;
  }
  const latest = snapshot.feeds.reduce<number | null>((best, feed) => {
    const since = feed.checkingSince ?? null;
    if (since === null) return best;
    return best === null || since > best ? since : best;
  }, null);
  return latest !== null && latest + 600_000 > snapshot.loadedAt;
}

function shareLinkNote(shared: number, partial: boolean): string {
  if (shared > 0) {
    const amount = partial ? `at least ${shared}` : String(shared);
    return ` Share links to ${amount} of them stop working.`;
  }
  return partial ? " Any share links to them stop working." : "";
}

function attentionSummary(errors: number): string {
  if (errors <= 0) return "all active feeds healthy";
  return errors === 1 ? "1 needs attention" : `${errors} need attention`;
}

function feedStatus(
  paused: boolean,
  waiting: boolean,
  checking: boolean,
  troubled: boolean,
): string {
  if (paused) return "Paused";
  if (waiting) return "Waiting to check...";
  if (checking) return "Checking...";
  return troubled ? "Needs attention" : "Healthy";
}

function previewDetail(
  preview: typeof FeedPreview.Type,
  choice: typeof RemovalChoice.Type,
): string {
  const count = {
    keep: preview.total,
    unread: preview.unread,
    all: preview.all,
  }[choice];
  const quantity = preview.partial ? `At least ${count}` : String(count);
  const noun = count === 1 && !preview.partial ? "article" : "articles";
  if (choice === "keep") {
    return `${quantity} ${noun} will stay in your library.`;
  }
  const reader =
    choice === "unread" ? preview.unreadInReader : preview.allInReader;
  const overlap =
    reader > 0 ? ` ${reader} also came from Readwise Reader.` : "";
  const shared =
    (choice === "unread" ? preview.unreadShared : preview.allShared) ?? 0;
  const links = shareLinkNote(shared, preview.partial);
  const protectedNote =
    choice === "unread"
      ? "Anything you opened, saved, loved or marked stays."
      : "Articles with highlights or notes stay.";
  return `${quantity} ${noun} will leave your library.${overlap}${links} ${protectedNote}`;
}

const SourcesModel = Schema.Struct({
  status: Schema.NullOr(AccountStatus),
  account: Schema.NullOr(Schema.String),
  binding: Schema.NullOr(Schema.Finite),
  loading: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
  snapshot: Schema.NullOr(SourcesSnapshot),
  feedUrl: Schema.String,
  busy: Schema.Boolean,
  notice: Schema.NullOr(Schema.String),
  actionProblem: Schema.NullOr(Schema.String),
  requestedRun: Schema.NullOr(Schema.Finite),
  removingFeedId: Schema.NullOr(Schema.String),
  removalChoice: RemovalChoice,
  removalPreview: Schema.NullOr(FeedPreview),
  removalPreviewLoading: Schema.Boolean,
  removalPreviewProblem: Schema.NullOr(Schema.String),
  removing: Schema.Boolean,
  removeProblem: Schema.NullOr(Schema.String),
  readwiseToken: Schema.Redacted(Schema.String),
  confirmDisconnectReadwise: Schema.Boolean,
});
type SourcesModel = typeof SourcesModel.Type;

const emptyAccount: Omit<SourcesModel, "status" | "account" | "binding"> = {
  loading: false,
  problem: null,
  snapshot: null,
  feedUrl: "",
  busy: false,
  notice: null,
  actionProblem: null,
  requestedRun: null,
  removingFeedId: null,
  removalChoice: "keep",
  removalPreview: null,
  removalPreviewLoading: false,
  removalPreviewProblem: null,
  removing: false,
  removeProblem: null,
  readwiseToken: Redacted.make(""),
  confirmDisconnectReadwise: false,
};

const SourcesView = Native.component({
  name: "SourcesView",
  props: Schema.Struct({
    canGoBack: Schema.Boolean,
    active: Schema.Boolean,
  }),
  model: SourcesModel,
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      status: null,
      account: null,
      binding: null,
      ...emptyAccount,
    }).run(Start.make({})),
  onPropsChange: (props, previous) =>
    props.active && !previous.active ? Message.Recheck() : undefined,
  subscriptions: () => [
    watchActiveAccount("sources-account", (account) =>
      Message.BindingChanged({ binding: account?.id ?? null }),
    ),
  ],
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    OpenServer: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Server()).pipe(Command.asNoop)),
    OpenSignIn: ($) =>
      $.run(Router.push(AppRoute, AppRoute.SignIn()).pipe(Command.asNoop)),
    Started: ($, { status, account }) => {
      const kept =
        account === $.model.account || status === "offline"
          ? $.model
          : { ...$.model, ...emptyAccount, account };
      return status === "signed_in"
        ? $.set({ ...kept, status, loading: true, problem: null }).run(
            LoadSources.make({}),
          )
        : $.set({ ...kept, status, loading: false, snapshot: null });
    },
    BindingChanged: ($, { binding }) => {
      if (binding === $.model.binding) return $;
      const next = $.evolve({ binding });
      return $.model.status === null
        ? next
        : next.evolve({ status: null, snapshot: null }).run(Start.make({}));
    },
    Recheck: ($) =>
      $.evolve({
        status: null,
        snapshot: null,
        problem: null,
        removingFeedId: null,
        removalPreview: null,
        confirmDisconnectReadwise: false,
      }).run(Start.make({})),
    Loaded: ($, { snapshot }) => {
      if (snapshot.account !== $.model.account) {
        return $.evolve({ status: null, snapshot: null }).run(Start.make({}));
      }
      const checking = isCheckingNow(snapshot, $.model.requestedRun);
      return $.evolve({
        loading: false,
        problem: null,
        snapshot,
        requestedRun: checking ? $.model.requestedRun : null,
      });
    },
    LoadFailed: ($, { message }) =>
      $.evolve({ loading: false, problem: message }),
    Refresh: ($) => $.evolve({ problem: null }).run(Start.make({})),
    UrlChanged: ($, { value }) =>
      $.evolve({ feedUrl: value, actionProblem: null }),
    AddFeed: ($) => {
      if ($.model.busy) return $;
      const parsed = parseFeedEntry($.model.feedUrl);
      if (parsed === null) {
        return $.evolve({
          actionProblem:
            "Enter a complete HTTP or HTTPS feed URL without a username or password.",
          notice: null,
        });
      }
      if (
        $.model.snapshot?.feeds.some((feed) => feed.url === parsed.url) === true
      ) {
        return $.evolve({
          actionProblem: "You already subscribe to this feed.",
          notice: null,
        });
      }
      return $.evolve({ busy: true, actionProblem: null, notice: null }).run(
        AddFeed.make({ url: parsed.url, title: parsed.title }),
      );
    },
    FeedAdded: ($, { notice, cleared, snapshot }) =>
      snapshot.account === $.model.account
        ? $.evolve({
            busy: false,
            notice,
            actionProblem: null,
            feedUrl: cleared ? "" : $.model.feedUrl,
            snapshot,
          })
        : $,
    ActionFailed: ($, { message }) =>
      $.evolve({ busy: false, actionProblem: message }),
    CheckNow: ($) => {
      if (
        $.model.busy ||
        isCheckingNow($.model.snapshot, $.model.requestedRun)
      ) {
        return $;
      }
      return $.evolve({ busy: true, actionProblem: null, notice: null }).run(
        CheckFeeds.make({}),
      );
    },
    CheckStarted: ($, { requestedRun, snapshot }) =>
      snapshot.account === $.model.account
        ? $.evolve({
            busy: false,
            requestedRun,
            snapshot,
            actionProblem: null,
          })
        : $,
    ToggleFeed: ($, { feedId, title }) =>
      $.model.busy
        ? $
        : $.evolve({ busy: true, actionProblem: null, notice: null }).run(
            ToggleFeed.make({ feedId, title }),
          ),
    FeedToggled: ($, { snapshot }) =>
      snapshot.account === $.model.account
        ? $.evolve({ busy: false, snapshot, actionProblem: null })
        : $,
    KeepSuggestion: ($, { feedId, title }) =>
      $.model.busy
        ? $
        : $.evolve({ busy: true, actionProblem: null, notice: null }).run(
            KeepSuggestion.make({ feedId, title }),
          ),
    SuggestionKept: ($, { notice, snapshot }) =>
      snapshot.account === $.model.account
        ? $.evolve({ busy: false, notice, snapshot, actionProblem: null })
        : $,
    OpenRemoval: ($, { feedId }) =>
      $.model.busy || $.model.removing
        ? $
        : $.evolve({
            removingFeedId: feedId,
            removalChoice: "keep",
            removalPreview: null,
            removalPreviewLoading: true,
            removalPreviewProblem: null,
            removing: false,
            removeProblem: null,
          }).run(LoadRemovalPreview.make({ feedId })),
    CancelRemoval: ($) =>
      $.model.removing
        ? $
        : $.evolve({
            removingFeedId: null,
            removalPreview: null,
            removalPreviewLoading: false,
            removalPreviewProblem: null,
            removeProblem: null,
          }),
    RetryRemovalPreview: ($) => {
      const feedId = $.model.removingFeedId;
      if (feedId === null || $.model.removalPreviewLoading) return $;
      return $.evolve({
        removalPreviewLoading: true,
        removalPreviewProblem: null,
      }).run(LoadRemovalPreview.make({ feedId }));
    },
    RemovalPreviewLoaded: ($, { preview }) =>
      $.evolve({
        removalPreview: preview,
        removalPreviewLoading: false,
        removalPreviewProblem: null,
      }),
    RemovalPreviewFailed: ($, { message }) =>
      $.evolve({
        removalPreviewLoading: false,
        removalPreviewProblem: message,
      }),
    SelectRemovalChoice: ($, { choice }) =>
      $.model.removing ? $ : $.evolve({ removalChoice: choice }),
    ConfirmRemoval: ($) => {
      const feedId = $.model.removingFeedId;
      if (
        feedId === null ||
        $.model.removing ||
        $.model.removalPreview === null
      ) {
        return $;
      }
      const feed = $.model.snapshot?.feeds.find((item) => item._id === feedId);
      if (!feed) return $;
      return $.evolve({ removing: true, removeProblem: null }).run(
        RemoveFeed.make({
          feedId: feed._id,
          title: feed.title,
          choice: $.model.removalChoice,
        }),
      );
    },
    FeedRemoved: ($, { notice, snapshot }) =>
      snapshot.account === $.model.account
        ? $.evolve({
            removingFeedId: null,
            removalPreview: null,
            removalPreviewLoading: false,
            removalPreviewProblem: null,
            removing: false,
            removeProblem: null,
            notice,
            actionProblem: null,
            snapshot,
          })
        : $,
    RemoveFailed: ($, { message }) =>
      $.evolve({ removing: false, removeProblem: message }),
    ReadwiseTokenChanged: ($, { value }) =>
      $.evolve({ readwiseToken: value, actionProblem: null }),
    ConnectReadwise: ($) => {
      const token = Redacted.value($.model.readwiseToken).trim();
      if ($.model.busy || token.length === 0) return $;
      return $.evolve({ busy: true, actionProblem: null, notice: null }).run(
        ConnectReadwise.make({ token: Redacted.make(token) }),
      );
    },
    ReadwiseConnected: ($, { notice, snapshot }) =>
      snapshot.account === $.model.account
        ? $.evolve({
            busy: false,
            notice,
            actionProblem: null,
            readwiseToken: Redacted.make(""),
            snapshot,
          })
        : $,
    SyncReadwise: ($) =>
      $.model.busy
        ? $
        : $.evolve({ busy: true, actionProblem: null, notice: null }).run(
            SyncReadwise.make({}),
          ),
    ReadwiseSynced: ($, { notice, snapshot }) =>
      snapshot.account === $.model.account
        ? $.evolve({ busy: false, notice, actionProblem: null, snapshot })
        : $,
    AskDisconnectReadwise: ($) =>
      $.model.busy ? $ : $.evolve({ confirmDisconnectReadwise: true }),
    CancelDisconnectReadwise: ($) =>
      $.model.busy ? $ : $.evolve({ confirmDisconnectReadwise: false }),
    ConfirmDisconnectReadwise: ($) =>
      $.model.busy
        ? $
        : $.evolve({
            busy: true,
            confirmDisconnectReadwise: false,
            actionProblem: null,
            notice: null,
          }).run(DisconnectReadwise.make({})),
    ReadwiseDisconnected: ($, { notice, snapshot }) =>
      snapshot.account === $.model.account
        ? $.evolve({ busy: false, notice, actionProblem: null, snapshot })
        : $,
  },
  view: (h, model) => {
    const snapshot = model.snapshot;
    const removingFeed =
      model.removingFeedId === null
        ? null
        : (snapshot?.feeds.find((feed) => feed._id === model.removingFeedId) ??
          null);

    if (removingFeed !== null) {
      return page(h).children(
        scrollBody(h).children(
          button(h, "Cancel", Message.CancelRemoval(), {
            disabled: model.removing,
          }),
          heading(h, "Unsubscribe"),
          section(h, removingFeed.title),
          body(
            h,
            "New posts will stop arriving. What should happen to the articles you already have?",
          ),
          model.removalPreviewLoading && caption(h, "Counting articles..."),
          model.removalPreviewProblem !== null &&
            card(h).children(
              alert(h, model.removalPreviewProblem),
              button(h, "Try again", Message.RetryRemovalPreview()),
            ),
          model.removalPreview !== null &&
            h.view.style({ gap: 14 }).children(
              ...removalChoices.map((option) =>
                choiceRow(h, {
                  id: `remove-${option.value}`,
                  label: option.title,
                  selected: model.removalChoice === option.value,
                  disabled: model.removing,
                  onPress: Message.SelectRemovalChoice({
                    choice: option.value,
                  }),
                }),
              ),
              body(h, previewDetail(model.removalPreview, model.removalChoice)),
              model.removalPreview.partial &&
                caption(
                  h,
                  "These counts cover only part of this feed. Your choice applies to the whole feed.",
                ),
              model.removeProblem !== null && alert(h, model.removeProblem),
              button(
                h,
                model.removing ? "Unsubscribing..." : "Unsubscribe",
                Message.ConfirmRemoval(),
                { danger: true, disabled: model.removing },
              ),
            ),
        ),
      );
    }

    const checking = isCheckingNow(snapshot, model.requestedRun);
    const waitingForRun =
      model.requestedRun !== null &&
      model.requestedRun > (snapshot?.check?.run ?? 0);
    const feeds = snapshot?.feeds ?? [];
    const activeCount = feeds.filter((feed) => feed.isActive).length;
    const pausedCount = feeds.length - activeCount;
    const errorCount = feeds.filter(
      (feed) => feed.isActive && feedTrouble(feed.lastError) !== null,
    ).length;
    const readwise = snapshot?.readwise ?? null;
    const showReadwise =
      readwise !== null &&
      (readwise.unavailable !== true || readwise.source === "saved");
    const readwiseRefused =
      readwise !== null && isReadwiseRefused(readwise.error);
    const readwiseSyncing =
      readwise !== null &&
      readwise.progress?.active === true &&
      readwise.error === null;
    const readwiseDraft = Redacted.value(model.readwiseToken);

    const healthSummary = () => {
      if (feeds.length === 0) return "No feeds added yet.";
      const parts = [
        `${activeCount} active`,
        pausedCount > 0 ? `${pausedCount} paused` : null,
        attentionSummary(errorCount),
      ].filter((part) => part !== null);
      return parts.join(", ");
    };

    return page(h).children(
      scrollBody(h).children(
        h.props.canGoBack && button(h, "Back", Message.Back()),
        heading(h, "Sources"),

        model.status === null && caption(h, "Opening your sources..."),
        model.status === "no_server" &&
          card(h).children(
            body(h, "Connect your Lyrid server to manage sources."),
            button(h, "Connect your account", Message.OpenServer(), {
              primary: true,
            }),
          ),
        model.status === "signed_out" &&
          card(h).children(
            body(h, "Sign in to manage sources."),
            button(h, "Sign in", Message.OpenSignIn(), { primary: true }),
          ),
        model.status === "offline" &&
          card(h).children(
            alert(
              h,
              "Could not reach your server. Check your connection and try again.",
            ),
            button(h, "Try again", Message.Refresh()),
          ),

        model.status === "signed_in" &&
          model.problem !== null &&
          card(h).children(
            alert(h, model.problem),
            button(h, "Try again", Message.Refresh(), {
              disabled: model.loading,
            }),
          ),

        model.status === "signed_in" &&
          model.loading &&
          snapshot === null &&
          caption(h, "Loading sources..."),

        model.status === "signed_in" &&
          snapshot !== null &&
          h.view.style({ gap: 18 }).children(
            card(h).children(
              h.text
                .style({ color: colors.ink, fontSize: 18, fontWeight: "600" })
                .children("Source health"),
              body(h, healthSummary()),
              checking &&
                caption(
                  h,
                  !waitingForRun &&
                    snapshot.check !== null &&
                    snapshot.check.total !== null &&
                    snapshot.check.total > 0
                    ? `Checked ${snapshot.check.processed} of ${snapshot.check.total}`
                    : "Checking feeds...",
                ),
              h.view
                .style({ flexDirection: "row", gap: 12, flexWrap: "wrap" })
                .children(
                  button(
                    h,
                    model.loading ? "Refreshing..." : "Refresh",
                    Message.Refresh(),
                    { disabled: model.loading },
                  ),
                  activeCount > 0 &&
                    !checking &&
                    button(h, "Check now", Message.CheckNow(), {
                      primary: true,
                      disabled: model.busy,
                    }),
                ),
            ),

            model.notice !== null && body(h, model.notice),
            model.actionProblem !== null && alert(h, model.actionProblem),

            section(h, "Add feed"),
            card(h).children(
              h.input
                .prop("accessibilityLabel", "Feed URL")
                .prop("placeholder", "https://example.com/feed.xml")
                .prop("value", model.feedUrl)
                .prop("keyboardType", "url")
                .prop("autoCapitalize", "none")
                .prop("autoCorrect", false)
                .prop("editable", !model.busy)
                .style(inputStyle)
                .on("input", ({ value }) => Message.UrlChanged({ value })),
              button(
                h,
                model.busy ? "Adding..." : "Add feed",
                Message.AddFeed(),
                {
                  primary: true,
                  disabled: model.busy || model.feedUrl.trim().length === 0,
                },
              ),
              caption(
                h,
                "New posts join your library. Lyrid will offer them when you sit down to read.",
              ),
            ),

            section(h, "Subscriptions"),
            feeds.length === 0 &&
              caption(
                h,
                "No subscriptions yet. Add a feed URL above to get started.",
              ),
            ...feeds.map((feed) => {
              const host = hostOf(feed.url);
              const trouble = feedTrouble(feed.lastError);
              const feedChecking = feed.isActive && checking;
              const waiting =
                feedChecking &&
                (waitingForRun || feed.checkRun !== snapshot.check?.run);
              const suggestion = feed.isActive
                ? (snapshot.suggestions.find(
                    (hint) => hint.feedId === feed._id,
                  ) ?? null)
                : null;
              const statusLine = feedStatus(
                !feed.isActive,
                waiting,
                feedChecking && (feed.checkingSince ?? null) !== null,
                trouble !== null,
              );

              return card(h)
                .key(`feed-${feed._id}`)
                .children(
                  h.view.style({ gap: 4 }).children(
                    h.text
                      .style({
                        color: colors.ink,
                        fontSize: 18,
                        fontWeight: "600",
                      })
                      .children(feed.title),
                    host !== null && caption(h, host),
                    caption(
                      h,
                      [
                        statusLine,
                        feed.articleCount !== undefined &&
                        feed.articleCount !== null
                          ? `${feed.articleCount} in your library`
                          : null,
                        feed.lastFetchedAt !== undefined &&
                        feed.lastFetchedAt !== null
                          ? `Fetched ${formatAgo(feed.lastFetchedAt, snapshot.loadedAt)}`
                          : null,
                      ]
                        .filter((item) => item !== null)
                        .join(", "),
                    ),
                  ),
                  trouble !== null && alert(h, trouble),
                  h.view
                    .style({ flexDirection: "row", gap: 12, flexWrap: "wrap" })
                    .children(
                      button(
                        h,
                        feed.isActive ? "Pause" : "Resume",
                        Message.ToggleFeed({
                          feedId: feed._id,
                          title: feed.title,
                        }),
                        { disabled: model.busy },
                      ),
                      button(
                        h,
                        "Unsubscribe",
                        Message.OpenRemoval({ feedId: feed._id }),
                        { danger: true, disabled: model.busy },
                      ),
                    ),
                  suggestion !== null &&
                    h.view
                      .style({
                        paddingTop: 10,
                        gap: 10,
                        borderTopWidth: 1,
                        borderColor: colors.line,
                      })
                      .children(
                        body(
                          h,
                          `You opened ${suggestion.opened} of the ${suggestion.offered} pieces offered from this feed. Still interested?`,
                        ),
                        h.view
                          .style({
                            flexDirection: "row",
                            gap: 12,
                            flexWrap: "wrap",
                          })
                          .children(
                            button(
                              h,
                              "Keep",
                              Message.KeepSuggestion({
                                feedId: feed._id,
                                title: feed.title,
                              }),
                              { disabled: model.busy },
                            ),
                            button(
                              h,
                              "Unsubscribe",
                              Message.OpenRemoval({ feedId: feed._id }),
                              { danger: true, disabled: model.busy },
                            ),
                          ),
                      ),
                );
            }),

            showReadwise &&
              readwise !== null &&
              h.view.style({ gap: 12 }).children(
                section(h, "Readwise Reader"),
                card(h).children(
                  readwise.unavailable === true &&
                    body(
                      h,
                      "Sync is paused for this account. Your imported articles are still here.",
                    ),
                  readwise.unavailable !== true &&
                    readwise.connected &&
                    h.view
                      .style({ gap: 8 })
                      .children(
                        body(
                          h,
                          readwise.last4 !== null
                            ? `Connected, token ending in ${readwise.last4}`
                            : "Connected",
                        ),
                        (readwise.checkedAt ?? readwise.syncedAt) !== null &&
                          caption(
                            h,
                            `Last checked ${formatAgo(readwise.checkedAt ?? readwise.syncedAt ?? snapshot.loadedAt, snapshot.loadedAt)}`,
                          ),
                        readwiseTrouble(readwise.error) !== null &&
                          alert(h, readwiseTrouble(readwise.error) ?? ""),
                        readwise.progress !== null &&
                          h.view
                            .style({ gap: 4 })
                            .children(
                              readwiseSyncing &&
                                caption(h, readwise.progress.phase),
                              caption(
                                h,
                                `${readwise.progress.scanned} checked, ${readwise.progress.imported} imported, ${readwise.progress.skipped} skipped`,
                              ),
                              readwise.progress.backfilling &&
                                caption(
                                  h,
                                  "Older items arrive in batches. You can close the app.",
                                ),
                            ),
                        readwise.pendingAnnotations !== null &&
                          caption(
                            h,
                            `${readwise.pendingAnnotations} articles awaiting annotation across your library.`,
                          ),
                        !readwiseRefused &&
                          button(
                            h,
                            readwise.error === null ? "Sync now" : "Sync again",
                            Message.SyncReadwise(),
                            { disabled: model.busy || readwiseSyncing },
                          ),
                      ),
                  readwise.unavailable !== true &&
                    !readwise.connected &&
                    body(
                      h,
                      "Bring in your Inbox, Later and Shortlist. Highlights sync both ways. Finishing a piece archives it in Reader.",
                    ),
                  readwise.unavailable !== true &&
                    (readwise.source !== "saved" || readwiseRefused) &&
                    h.view.style({ gap: 10 }).children(
                      readwise.source === "deployment" &&
                        caption(
                          h,
                          "This uses the reader's shared Readwise token. Connect your own to replace it.",
                        ),
                      h.input
                        .prop("accessibilityLabel", "Readwise access token")
                        .prop("placeholder", "Readwise access token")
                        .prop("value", readwiseDraft)
                        .prop("secureTextEntry", true)
                        .prop("autoCapitalize", "none")
                        .prop("autoCorrect", false)
                        .prop("editable", !model.busy)
                        .style(inputStyle)
                        .on("input", ({ value }) =>
                          Message.ReadwiseTokenChanged({
                            value: Redacted.make(value),
                          }),
                        ),
                      button(h, "Connect Readwise", Message.ConnectReadwise(), {
                        primary: true,
                        disabled:
                          model.busy || readwiseDraft.trim().length === 0,
                      }),
                    ),
                  readwise.source === "saved" &&
                    !model.confirmDisconnectReadwise &&
                    button(
                      h,
                      "Disconnect Readwise",
                      Message.AskDisconnectReadwise(),
                      { danger: true, disabled: model.busy },
                    ),
                  readwise.source === "saved" &&
                    model.confirmDisconnectReadwise &&
                    confirmBox(h, {
                      title: "Disconnect Readwise?",
                      detail: "Articles already imported stay in your library.",
                      confirmLabel: "Disconnect",
                      onConfirm: Message.ConfirmDisconnectReadwise(),
                      onCancel: Message.CancelDisconnectReadwise(),
                      danger: true,
                      busy: model.busy,
                    }),
                ),
              ),
          ),
      ),
    );
  },
});

export const SourcesScreen = Component.provide(
  SourcesView,
  Layer.mergeAll(
    Start.layer,
    LoadSources.layer,
    AddFeed.layer,
    CheckFeeds.layer,
    ToggleFeed.layer,
    KeepSuggestion.layer,
    LoadRemovalPreview.layer,
    RemoveFeed.layer,
    ConnectReadwise.layer,
    SyncReadwise.layer,
    DisconnectReadwise.layer,
  ),
);
