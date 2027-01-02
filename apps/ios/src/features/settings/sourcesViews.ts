import type { Native } from "@effect/ui-native";
import { Redacted } from "effect";
import { type BarItem, nativeButtons } from "../../ui/native";
import { loading, problem, quietButton, text } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { cell, infoCell, inputCell, pressCell, section } from "./rows";
import { formatAgo } from "./settingsUi";
import {
  feedTrouble,
  hostOf,
  isCheckingNow,
  isReadwiseRefused,
  Message,
  previewDetail,
  readwiseTrouble,
  removalChoices,
  type SourcesModel,
} from "./sourcesModel";

type H = Native.H<typeof Message.Type>;

export function signedOutSources(h: H, model: SourcesModel) {
  return [
    model.status === null && loading(h, "Opening your sources..."),
    model.status === "no_server" &&
      section(
        h,
        {
          id: "no-server",
          footer: "Connect your Lyrid server to manage sources.",
        },
        [
          pressCell(h, {
            id: "connect",
            title: "Connect your account",
            onPress: Message.OpenServer(),
          }),
        ],
      ),
    model.status === "signed_out" &&
      section(h, { id: "signed-out", footer: "Sign in to manage sources" }, [
        pressCell(h, {
          id: "sign-in",
          title: "Sign in",
          onPress: Message.OpenSignIn(),
        }),
      ]),
    model.status === "offline" &&
      problem(h, "Couldn’t reach your server.", {
        onPress: Message.Refresh(),
      }),
  ];
}

export function removal(h: H, model: SourcesModel, name: string) {
  const preview = model.removalPreview;
  return [
    section(h, { id: "removal" }, [
      cell(h).children(text(h, name, { fontFamily: serif, fontSize: 22 })),
      cell(h).children(
        text(
          h,
          "New posts will stop arriving. What should happen to the articles you already have?",
        ),
      ),
      model.removalPreviewLoading &&
        model.removalPreview === null &&
        model.removalPreviewProblem === null &&
        cell(h).children(loading(h, "Counting articles…")),
      model.removalPreviewProblem !== null &&
        cell(h).children(
          problem(h, model.removalPreviewProblem, {
            onPress: Message.RetryRemovalPreview(),
          }),
        ),
      ...(preview === null
        ? []
        : removalChoices.map((option) =>
            pressCell(h, {
              id: `remove-${option.value}`,
              title: option.title,
              symbol:
                model.removalChoice === option.value
                  ? "checkmark.circle.fill"
                  : "circle",
              selected: model.removalChoice === option.value,
              disabled: model.removing,
              onPress: Message.SelectRemovalChoice({ choice: option.value }),
            }),
          )),
      preview !== null &&
        cell(h).children(
          text(
            h,
            previewDetail(preview, model.removalChoice),
            type.subheadline,
          ),
        ),
      preview !== null &&
        preview.partial &&
        cell(h).children(
          text(
            h,
            "These counts cover only part of this feed. Your choice applies to the whole feed.",
            type.footnote,
            theme.muted,
          ),
        ),
    ]),
    preview !== null &&
      section(h, { id: "unsubscribe" }, [
        pressCell(h, {
          id: "confirm-unsubscribe",
          title: model.removing ? "Unsubscribing..." : "Unsubscribe",
          danger: true,
          disabled: model.removing,
          onPress: Message.ConfirmRemoval(),
        }),
        model.removeProblem !== null &&
          cell(h).children(problem(h, model.removeProblem)),
      ]),
  ];
}

function health(h: H, model: SourcesModel) {
  const feeds = model.snapshot?.feeds ?? [];
  const failed = feeds.filter(
    (feed) => feed.isActive && feedTrouble(feed.lastError) !== null,
  );
  const first = failed[0];
  if (first !== undefined) {
    return [
      problem(
        h,
        failed.length === 1
          ? `“${first.title}” couldn’t be fetched.`
          : `${failed.length} feeds couldn’t be fetched.`,
      ),
    ];
  }
  if (feeds.length === 0) return [];
  const active = feeds.filter((feed) => feed.isActive).length;
  const paused = feeds.length - active;
  return [
    text(
      h,
      [
        `${active} active`,
        paused > 0 ? `${paused} paused` : null,
        "all active feeds healthy",
      ]
        .filter((part) => part !== null)
        .join(", "),
      type.subheadline,
      theme.pencil,
    ),
  ];
}

function feedCell(
  h: H,
  model: SourcesModel,
  snapshot: NonNullable<SourcesModel["snapshot"]>,
  feed: NonNullable<SourcesModel["snapshot"]>["feeds"][number],
) {
  const checking = feed.isActive && isCheckingNow(snapshot, model.requestedRun);
  const waiting =
    checking &&
    ((model.requestedRun !== null &&
      model.requestedRun > (snapshot.check?.run ?? 0)) ||
      feed.checkRun !== snapshot.check?.run);
  const host = hostOf(feed.url);
  const trouble = feedTrouble(feed.lastError);
  const suggestion = feed.isActive
    ? snapshot.suggestions.find((hint) => hint.feedId === feed._id)
    : undefined;
  const menu: BarItem = {
    id: `manage-${feed._id}`,
    symbol: "ellipsis.circle",
    label: `Manage ${feed.title}`,
    disabled: model.busy,
    menu: [
      {
        items: [
          {
            id: "toggle",
            title: feed.isActive ? "Pause" : "Resume",
            symbol: feed.isActive ? "pause" : "play",
          },
          { id: "remove", title: "Unsubscribe…", symbol: "minus.circle" },
        ],
      },
    ],
  };
  const line = (words: string, color: Native.Color = theme.ink) =>
    text(h, words, type.subheadline, color);
  return cell(h).children(
    h.view.style({ flexDirection: "row", gap: 8 }).children(
      h.view
        .style({ flex: 1, gap: 6 })
        .children(
          text(h, feed.title, type.headline),
          host !== null && line(host, theme.muted),
          !feed.isActive && line("Paused"),
          typeof feed.articleCount === "number" &&
            line(`${feed.articleCount} in your library`),
          typeof feed.lastFetchedAt === "number" &&
            line(`Fetched ${formatAgo(feed.lastFetchedAt, snapshot.loadedAt)}`),
          waiting && line("Waiting to check…"),
          checking &&
            !waiting &&
            typeof feed.checkingSince === "number" &&
            line("Checking…"),
          !checking && trouble !== null && line(trouble),
        ),
      nativeButtons(h, {
        id: `manage-${feed._id}`,
        look: "plain",
        items: [menu],
        onSelect: (id) =>
          id === "toggle"
            ? Message.ToggleFeed({ feedId: feed._id, title: feed.title })
            : Message.OpenRemoval({ feedId: feed._id }),
      }),
    ),
    suggestion !== undefined &&
      h.view
        .style({
          paddingTop: 10,
          gap: 10,
          borderTopWidth: 1,
          borderColor: theme.separator,
        })
        .children(
          line(
            `You opened ${suggestion.opened} of the ${suggestion.offered} pieces offered from this feed. Still interested?`,
          ),
          h.view.style({ flexDirection: "row", gap: 8 }).children(
            quietButton(h, {
              label: "Keep",
              disabled: model.busy,
              onPress: Message.KeepSuggestion({
                feedId: feed._id,
                title: feed.title,
              }),
            }),
            quietButton(h, {
              label: "Unsubscribe…",
              disabled: model.busy,
              onPress: Message.OpenRemoval({ feedId: feed._id }),
            }),
          ),
        ),
  );
}

function readwise(
  h: H,
  model: SourcesModel,
  snapshot: NonNullable<SourcesModel["snapshot"]>,
) {
  const status = snapshot.readwise;
  if (status.unavailable === true && status.source !== "saved") return [];
  const paused = status.unavailable === true;
  const refused = isReadwiseRefused(status.error);
  const syncing = status.progress?.active === true && status.error === null;
  const checked = status.checkedAt ?? status.syncedAt;
  const trouble = readwiseTrouble(status.error);
  const draft = Redacted.value(model.readwiseToken);
  const connected = !paused && status.connected;
  const entering = !paused && (status.source !== "saved" || refused);
  const words = (value: string) => cell(h).children(text(h, value));
  return [
    section(h, { id: "readwise", header: "Readwise Reader" }, [
      paused &&
        words(
          "Sync is paused for this account. Your imported articles are still here.",
        ),
      connected &&
        words(
          status.last4 !== null
            ? `Connected · Token ending in ${status.last4}`
            : "Connected",
        ),
      connected &&
        checked !== null &&
        words(`Last checked ${formatAgo(checked, snapshot.loadedAt)}`),
      connected && trouble !== null && cell(h).children(problem(h, trouble)),
      connected &&
        status.progress !== null &&
        cell(h).children(
          syncing && loading(h, status.progress.phase),
          text(
            h,
            `${status.progress.scanned} checked · ${status.progress.imported} imported · ${status.progress.skipped} skipped`,
            type.subheadline,
          ),
          status.progress.backfilling &&
            text(
              h,
              "Older items arrive in batches. You can close the app.",
              type.footnote,
            ),
        ),
      connected &&
        status.pendingAnnotations !== null &&
        cell(h).children(
          text(
            h,
            `${status.pendingAnnotations} articles awaiting annotation across your library.`,
            type.footnote,
          ),
        ),
      connected &&
        !refused &&
        pressCell(h, {
          id: "sync-readwise",
          title: status.error === null ? "Sync now" : "Sync again",
          disabled: model.busy || syncing,
          onPress: Message.SyncReadwise(),
        }),
      !paused &&
        !status.connected &&
        words(
          "Bring in your Inbox, Later and Shortlist. Highlights sync both ways. Finishing a piece archives it in Reader.",
        ),
      entering &&
        status.source === "deployment" &&
        cell(h).children(
          text(
            h,
            "This uses the reader’s shared Readwise token. Connect your own to replace it.",
            type.footnote,
            theme.pencil,
          ),
        ),
      entering &&
        inputCell(h, {
          label: "Readwise access token",
          placeholder: "Readwise access token",
          value: draft,
          secure: true,
          editable: !model.busy,
          onInput: (value) =>
            Message.ReadwiseTokenChanged({ value: Redacted.make(value) }),
        }),
      entering &&
        pressCell(h, {
          id: "connect-readwise",
          title: "Connect Readwise",
          disabled: model.busy || draft.trim().length === 0,
          onPress: Message.ConnectReadwise(),
        }),
      status.source === "saved" &&
        pressCell(h, {
          id: "disconnect-readwise",
          title: "Disconnect Readwise",
          danger: true,
          disabled: model.busy,
          onPress: Message.AskDisconnectReadwise(),
        }),
    ]),
  ];
}

function opmlProgress(h: H, model: SourcesModel) {
  const entries = model.opmlEntries;
  if (entries.length === 0) return [];
  const outcomes = model.opmlOutcomes;
  const complete = outcomes.length >= entries.length;
  const created = outcomes.filter((item) => item.status === "created").length;
  const duplicates = outcomes.filter(
    (item) => item.status === "duplicate",
  ).length;
  return [
    section(h, { id: "opml-progress", header: "OPML import" }, [
      complete
        ? cell(h).children(
            text(
              h,
              `${created} added · ${duplicates} already subscribed · ${entries.length - created - duplicates} invalid`,
              type.subheadline,
            ),
          )
        : cell(h).children(
            loading(h, `${outcomes.length} of ${entries.length} processed`),
          ),
      !complete &&
        !model.busy &&
        pressCell(h, {
          id: "resume-import",
          title: "Resume import",
          onPress: Message.ImportOpml(),
        }),
      outcomes.length > 0 &&
        pressCell(h, {
          id: "import-details",
          title: "Import details",
          chevron: true,
          onPress: Message.OpenOpmlDetails(),
        }),
    ]),
  ];
}

function readingList(h: H, snapshot: NonNullable<SourcesModel["snapshot"]>) {
  return section(
    h,
    {
      id: "reading-list",
      footer: `Choose a file or connect Instapaper in Safari. Check your account on ${snapshot.origin} before saving.`,
    },
    [
      pressCell(h, {
        id: "import-reading-list",
        title: "Import a reading list…",
        onPress: Message.OpenReadingList({
          url: `${snapshot.origin}/feeds?section=reading-lists`,
        }),
      }),
    ],
  );
}

export function opmlImport(h: H, model: SourcesModel) {
  return [
    section(
      h,
      {
        id: "opml",
        header: "Import OPML",
        footer:
          "Paste the contents of an OPML or XML export from your feed reader. Up to 2,000 feeds. New posts join your library.",
      },
      [
        inputCell(h, {
          label: "OPML or XML",
          placeholder: "Paste OPML or XML",
          value: model.opmlText,
          multiline: true,
          editable: !model.busy,
          onInput: (value) => Message.OpmlTextChanged({ value }),
        }),
        model.opmlProblem !== null &&
          cell(h).children(problem(h, model.opmlProblem)),
        pressCell(h, {
          id: "import-opml-confirm",
          title: model.busy ? "Importing..." : "Import OPML",
          disabled: model.busy || model.opmlText.trim().length === 0,
          onPress: Message.ImportOpml(),
        }),
      ],
    ),
  ];
}

const outcomeLabel = (result: SourcesModel["opmlOutcomes"][number]) => {
  if (result.message !== undefined) return result.message;
  switch (result.status) {
    case "created":
      return "Subscribed";
    case "duplicate":
      return "Already subscribed";
    case "invalid":
      return "Invalid feed";
  }
};

export function opmlDetails(h: H, model: SourcesModel) {
  if (model.opmlOutcomes.length === 0) {
    return [
      section(h, { id: "opml-details" }, [
        infoCell(h, "No import details yet."),
      ]),
    ];
  }
  return [
    section(
      h,
      { id: "opml-details" },
      model.opmlOutcomes.map((result) =>
        cell(h).children(
          text(h, result.url, type.subheadline),
          text(h, outcomeLabel(result), type.footnote, theme.muted),
        ),
      ),
    ),
  ];
}

export function sourceList(h: H, model: SourcesModel) {
  const snapshot = model.snapshot;
  const status = [
    model.problem !== null &&
      problem(h, model.problem, {
        onPress: Message.Refresh(),
        disabled: model.loading,
      }),
    model.loading &&
      snapshot === null &&
      model.problem === null &&
      loading(h, "Loading sources…"),
  ];
  if (snapshot === null) return status;
  const feeds = snapshot.feeds;
  const checking = isCheckingNow(snapshot, model.requestedRun);
  const waiting =
    model.requestedRun !== null &&
    model.requestedRun > (snapshot.check?.run ?? 0);
  const check = snapshot.check;
  const report = health(h, model);
  return [
    ...status,
    report.length > 0 &&
      section(h, { id: "health" }, [cell(h).children(...report)]),
    model.actionProblem !== null && problem(h, model.actionProblem),
    section(
      h,
      {
        id: "feeds",
        header: "Feeds",
        footer:
          "New posts join your library. Lyrid will offer them when you sit down to read.",
      },
      [
        inputCell(h, {
          label: "Feed URL",
          placeholder: "Feed URL",
          value: model.feedUrl,
          url: true,
          editable: !model.busy,
          onInput: (value) => Message.UrlChanged({ value }),
        }),
        pressCell(h, {
          id: "add-feed",
          title: "Add feed",
          symbol: "plus",
          disabled: model.busy || model.feedUrl.trim().length === 0,
          onPress: Message.AddFeed(),
        }),
        pressCell(h, {
          id: "import-opml",
          title: "Import OPML",
          symbol: "doc.badge.plus",
          disabled: model.busy,
          onPress: Message.OpenOpmlImport(),
        }),
        model.notice !== null &&
          cell(h).children(text(h, model.notice, type.subheadline)),
      ],
    ),
    ...opmlProgress(h, model),
    section(h, { id: "subscriptions", header: "Subscriptions" }, [
      feeds.length === 0 && infoCell(h, "No subscriptions yet."),
      checking &&
        cell(h).children(
          loading(
            h,
            !waiting &&
              check !== null &&
              check.total !== null &&
              check.total > 0
              ? `Checked ${check.processed} of ${check.total}`
              : "Checking feeds…",
          ),
        ),
      !checking &&
        feeds.some((feed) => feed.isActive) &&
        pressCell(h, {
          id: "check-now",
          title: "Check now",
          symbol: "arrow.clockwise",
          disabled: model.busy,
          onPress: Message.CheckNow(),
        }),
      ...feeds.map((feed) => feedCell(h, model, snapshot, feed)),
    ]),
    ...readwise(h, model, snapshot),
    readingList(h, snapshot),
    section(h, { id: "apps" }, [
      pressCell(h, {
        id: "apps",
        title: "Sending from other apps",
        chevron: true,
        onPress: Message.OpenApps(),
      }),
    ]),
    model.busy && loading(h, "Working…"),
  ];
}
