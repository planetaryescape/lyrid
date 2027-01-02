import { Native } from "@effect/ui-native";
import { Alert, Linking } from "@effect/ui-native/kit";
import { Layer, Redacted, Result, Schema } from "effect";
import { Command, Component, Router } from "effect/ui";
import { watchActiveAccount } from "../../app/AccountSessionHost";
import { AppRoute } from "../../app/Routes";
import { topBar, edgeScreen } from "../../ui/pieces";
import {
  connectedApps,
  CreateAppToken,
  LoadTokens,
  RevokeAppToken,
  tokenLayers,
} from "./connectedApps";
import { formScroll } from "./rows";
import {
  AddFeed,
  CheckFeeds,
  ConnectReadwise,
  DisconnectReadwise,
  ImportOpml,
  KeepSuggestion,
  LoadRemovalPreview,
  LoadSources,
  RemoveFeed,
  Start,
  SyncReadwise,
  ToggleFeed,
} from "./sourcesCommands";
import {
  emptyAccount,
  isCheckingNow,
  Message,
  parseFeedEntry,
  SourcesModel,
} from "./sourcesModel";
import { parseOpml } from "./sourcesOpml";
import {
  opmlDetails,
  opmlImport,
  removal,
  signedOutSources,
  sourceList,
} from "./sourcesViews";

function ask(options: {
  readonly title: string;
  readonly message: string;
  readonly confirm: string;
}) {
  return Alert.Alert.make({
    title: options.title,
    message: options.message,
    buttons: [
      { id: "cancel", text: "Cancel", style: "cancel" },
      { id: "confirm", text: options.confirm, style: "destructive" },
    ],
  });
}

const confirmed = (pressed: Result.Result<string | undefined, unknown>) =>
  Result.getOrUndefined(pressed) === "confirm";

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
    Back: ($) => {
      if ($.model.removingFeedId !== null) {
        return $.model.removing
          ? $
          : $.evolve({
              removingFeedId: null,
              removalPreview: null,
              removalPreviewLoading: false,
              removalPreviewProblem: null,
              removeProblem: null,
            });
      }
      if ($.model.apps) {
        return $.evolve({
          apps: false,
          createdToken: null,
          tokenProblem: null,
        });
      }
      if ($.model.opmlOpen) {
        return $.evolve({ opmlOpen: false, opmlProblem: null });
      }
      if ($.model.opmlDetails) return $.evolve({ opmlDetails: false });
      return $.run(Router.Back.make().pipe(Command.asNoop));
    },
    OpenServer: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Server()).pipe(Command.asNoop)),
    OpenSignIn: ($) =>
      $.run(Router.push(AppRoute, AppRoute.SignIn()).pipe(Command.asNoop)),
    Started: ($, { status, account }) => {
      const kept =
        account === $.model.account || status === "offline"
          ? $.model
          : { ...$.model, ...emptyAccount, account };
      if (status !== "signed_in") {
        return $.set({ ...kept, status, loading: false, snapshot: null });
      }
      const next = $.set({
        ...kept,
        status,
        loading: true,
      }).run(LoadSources.make({}));
      return kept.apps ? next.run(LoadTokens.make({ account })) : next;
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
        removingFeedId: null,
        removalPreview: null,
        removalPreviewLoading: false,
        removalPreviewProblem: null,
        removeProblem: null,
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
    Refresh: ($) =>
      $.evolve({ problem: null, loading: true }).run(Start.make({})),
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
    AskDisconnectReadwise: ($) => {
      if ($.model.busy) return $;
      const account = $.model.account;
      return $.run(
        ask({
          title: "Disconnect Readwise?",
          message: "Articles already imported stay in your library.",
          confirm: "Disconnect",
        }).pipe(
          Command.map((pressed) =>
            Message.DisconnectAnswered({
              account,
              confirmed: confirmed(pressed),
            }),
          ),
        ),
      );
    },
    DisconnectAnswered: ($, answer) =>
      !answer.confirmed || answer.account !== $.model.account || $.model.busy
        ? $
        : $.evolve({ busy: true, actionProblem: null, notice: null }).run(
            DisconnectReadwise.make({}),
          ),
    ReadwiseDisconnected: ($, { notice, snapshot }) =>
      snapshot.account === $.model.account
        ? $.evolve({ busy: false, notice, actionProblem: null, snapshot })
        : $,
    OpenApps: ($) =>
      $.evolve({ apps: true, tokensFailure: null }).run(
        LoadTokens.make({ account: $.model.account }),
      ),
    OpenOpmlImport: ($) =>
      $.evolve({ opmlOpen: true, opmlDetails: false, opmlProblem: null }),
    OpmlTextChanged: ($, { value }) =>
      $.evolve({ opmlText: value, opmlProblem: null }),
    OpenOpmlDetails: ($) => $.evolve({ opmlDetails: true }),
    OpenReadingList: ($, { url }) =>
      $.run(Linking.Open.make({ url }).pipe(Command.asNoop)),
    ImportOpml: ($) => {
      if ($.model.busy) return $;
      const resuming =
        !$.model.opmlOpen &&
        $.model.opmlEntries.length > 0 &&
        $.model.opmlOutcomes.length < $.model.opmlEntries.length;
      if (resuming) {
        return $.evolve({
          busy: true,
          actionProblem: null,
          notice: null,
        }).run(
          ImportOpml.make({
            entries: $.model.opmlEntries,
            start: $.model.opmlOutcomes.length,
          }),
        );
      }
      const parsed = parseOpml($.model.opmlText);
      if (!parsed.ok) {
        return $.evolve({
          opmlProblem: parsed.message,
          actionProblem: null,
        });
      }
      return $.evolve({
        busy: true,
        actionProblem: null,
        notice: null,
        opmlOpen: false,
        opmlProblem: null,
        opmlText: "",
        opmlEntries: parsed.entries,
        opmlOutcomes: [],
      }).run(ImportOpml.make({ entries: parsed.entries, start: 0 }));
    },
    OpmlResult: ($, result) => {
      if (result.account !== null && result.account !== $.model.account) {
        return $;
      }
      const snapshot =
        result.snapshot !== null && result.snapshot.account === $.model.account
          ? result.snapshot
          : $.model.snapshot;
      return $.evolve({
        busy: false,
        opmlOutcomes: [...$.model.opmlOutcomes, ...result.outcomes],
        snapshot,
        actionProblem: result.message,
      });
    },
    RetryTokens: ($) =>
      $.evolve({ tokensFailure: null, tokens: null }).run(
        LoadTokens.make({ account: $.model.account }),
      ),
    TokensLoaded: ($, { account, tokens }) =>
      account === $.model.account
        ? $.evolve({ tokens, tokensFailure: null })
        : $,
    TokensFailed: ($, { account, message }) =>
      account === $.model.account ? $.evolve({ tokensFailure: message }) : $,
    TokenNameChanged: ($, { value }) =>
      $.evolve({ tokenName: value, tokenProblem: null }),
    CreateToken: ($) => {
      const name = $.model.tokenName.trim();
      if ($.model.tokenBusy || name.length === 0) return $;
      return $.evolve({ tokenBusy: true, tokenProblem: null }).run(
        CreateAppToken.make({ name }),
      );
    },
    TokenCreated: ($, { account, id, token, tokens }) =>
      account === $.model.account
        ? $.evolve({
            tokenName: "",
            tokenBusy: false,
            tokenProblem: null,
            createdToken: { id, token },
            tokens: tokens ?? $.model.tokens,
          })
        : $,
    TokenCreateFailed: ($, { message }) =>
      $.evolve({ tokenBusy: false, tokenProblem: message }),
    DismissCreatedToken: ($) => $.evolve({ createdToken: null }),
    AskRevokeToken: ($, { tokenId }) => {
      const token = $.model.tokens?.find((item) => item.id === tokenId);
      if ($.model.tokenBusy || token === undefined) return $;
      const account = $.model.account;
      return $.evolve({ tokenProblem: null }).run(
        ask({
          title: `Revoke the token for ${token.name}?`,
          message:
            "That app stops working with your library. Articles it added stay.",
          confirm: "Revoke",
        }).pipe(
          Command.map((pressed) =>
            Message.RevokeAnswered({
              tokenId,
              account,
              confirmed: confirmed(pressed),
            }),
          ),
        ),
      );
    },
    RevokeAnswered: ($, answer) =>
      !answer.confirmed ||
      answer.account !== $.model.account ||
      $.model.tokenBusy
        ? $
        : $.evolve({ tokenBusy: true, tokenProblem: null }).run(
            RevokeAppToken.make({ tokenId: answer.tokenId }),
          ),
    TokenRevoked: ($, { tokenId }) =>
      $.evolve({
        tokenBusy: false,
        tokenProblem: null,
        createdToken:
          $.model.createdToken?.id === tokenId ? null : $.model.createdToken,
        tokens: $.model.tokens?.filter((token) => token.id !== tokenId) ?? null,
      }),
    TokenRevokeFailed: ($, { message }) =>
      $.evolve({ tokenBusy: false, tokenProblem: message }),
  },
  view: (h, model) => {
    const removingFeed = model.snapshot?.feeds.find(
      (feed) => feed._id === model.removingFeedId,
    );
    const shownPage = () => {
      if (model.status !== "signed_in") return "closed";
      if (removingFeed !== undefined) return "removal";
      if (model.apps) return "apps";
      if (model.opmlOpen) return "opml";
      if (model.opmlDetails) return "details";
      return "list";
    };
    const page = shownPage();
    const pageContent = () => {
      if (page === "closed") return signedOutSources(h, model);
      if (removingFeed !== undefined) {
        return removal(h, model, removingFeed.title);
      }
      if (page === "apps") return connectedApps(h, model);
      if (page === "opml") return opmlImport(h, model);
      if (page === "details") return opmlDetails(h, model);
      return sourceList(h, model);
    };
    const pageLeading = () => {
      if (page === "removal") {
        return {
          leading: [
            {
              id: "cancel",
              title: "Cancel",
              label: "Cancel",
              disabled: model.removing,
            },
          ],
        };
      }
      return h.props.canGoBack ||
        page === "apps" ||
        page === "opml" ||
        page === "details"
        ? { back: Message.Back() }
        : {};
    };
    const pageTitle = () => {
      if (page === "removal") return "Unsubscribe";
      if (page === "apps") return "Sending from other apps";
      if (page === "opml") return "Import OPML";
      if (page === "details") return "Import details";
      return "Sources";
    };
    return edgeScreen(h).children(
      topBar(h, {
        title: pageTitle(),
        ...pageLeading(),
        ...(page === "list"
          ? {
              trailing: [
                {
                  id: "refresh",
                  symbol: "arrow.clockwise",
                  label: "Refresh",
                  disabled: model.loading,
                },
              ],
            }
          : {}),
        onPress: (id) =>
          id === "cancel" ? Message.CancelRemoval() : Message.Refresh(),
      }),
      formScroll(h)
        .key(page)
        .children(...pageContent()),
    );
  },
});

export const SourcesScreen = Component.provide(
  SourcesView,
  Layer.mergeAll(
    Start.layer,
    LoadSources.layer,
    AddFeed.layer,
    ImportOpml.layer,
    CheckFeeds.layer,
    ToggleFeed.layer,
    KeepSuggestion.layer,
    LoadRemovalPreview.layer,
    RemoveFeed.layer,
    ConnectReadwise.layer,
    SyncReadwise.layer,
    DisconnectReadwise.layer,
    tokenLayers,
  ),
);
