import { Native } from "@effect/ui-native";
import {
  AccessibilityInfo,
  Alert,
  Pressable,
  Share,
  Switch,
} from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import {
  group,
  loading,
  problem,
  screen,
  screenScroll,
  symbol,
  text,
  topBar,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { type } from "../../ui/type";

const ShareLevel = Schema.Literals(["everything", "margin", "text"]);
type ShareLevelType = typeof ShareLevel.Type;

const ShareLinkState = Schema.Struct({
  token: Schema.String,
  fullText: Schema.Boolean,
  takenDown: Schema.Boolean,
});

const ShareKind = Schema.Literals(["article", "book", "passage"]);

const ShareLinksDoc = Schema.Struct({
  kind: ShareKind,
  everything: Schema.NullOr(ShareLinkState),
  margin: Schema.NullOr(ShareLinkState),
  text: Schema.NullOr(ShareLinkState),
});

const UncheckedNote = Schema.Struct({
  _id: Schema.String,
  type: Schema.String,
  fallacyName: Schema.optionalKey(Schema.String),
  anchorText: Schema.String,
  content: Schema.String,
  okToShare: Schema.Boolean,
});

const UncheckedNotesPage = Schema.Struct({
  page: Schema.Array(UncheckedNote),
  isDone: Schema.Boolean,
  continueCursor: Schema.String,
});

const UncheckedQuestion = Schema.Struct({
  question: Schema.String,
  okToShare: Schema.Boolean,
});

const ShareSnapshot = Schema.Struct({
  origin: Schema.String,
  links: Schema.NullOr(ShareLinksDoc),
  notes: Schema.Array(UncheckedNote),
  question: Schema.NullOr(UncheckedQuestion),
});

const ALL_LEVELS: ReadonlyArray<ShareLevelType> = [
  "everything",
  "margin",
  "text",
];

function levelTitle(level: ShareLevelType): string {
  switch (level) {
    case "everything":
      return "With your notes";
    case "margin":
      return "Without your notes";
    case "text":
      return "No notes";
  }
}

function levelDetail(level: ShareLevelType): string {
  switch (level) {
    case "everything":
      return "Lyrid’s margin notes and summary, and your highlights, notes, kept answers and reflection.";
    case "margin":
      return "Lyrid’s margin notes and summary, and nothing you wrote.";
    case "text":
      return "No notes, highlights or summary.";
  }
}

function linkForLevel(
  links: typeof ShareLinksDoc.Type,
  level: ShareLevelType,
): typeof ShareLinkState.Type | null {
  switch (level) {
    case "everything":
      return links.everything;
    case "margin":
      return links.margin;
    case "text":
      return links.text;
  }
}

function isTakenDown(links: typeof ShareLinksDoc.Type): boolean {
  return (
    links.everything?.takenDown === true ||
    links.margin?.takenDown === true ||
    links.text?.takenDown === true
  );
}

function reachDescription(kind: typeof ShareKind.Type): string {
  const base =
    "Anyone with the link can read it without an account. The link shows later changes too, until you turn it off.";
  switch (kind) {
    case "article":
      return base;
    case "passage":
      return `${base} It shows the whole passage, in the World English Bible.`;
    case "book":
      return `${base} It shows notes and short quotes, never the text of the book.`;
  }
}

function noteLabel(note: typeof UncheckedNote.Type): string {
  if (note.fallacyName && note.fallacyName.trim().length > 0) {
    return note.fallacyName.trim();
  }
  return note.type;
}

function sharedUrl(origin: string, token: string): string {
  const cleanOrigin = origin.endsWith("/") ? origin.slice(0, -1) : origin;
  return `${cleanOrigin}/shared/${token}`;
}

function sectionCard(): Native.ViewStyle {
  return {
    backgroundColor: theme.surface,
    borderRadius: 26,
    overflow: "hidden",
  };
}

const Message = UiSchema.TaggedEnum({
  Back: {},
  Load: {},
  Loaded: { snapshot: ShareSnapshot },
  LoadFailed: { message: Schema.String },
  SelectLevel: { level: ShareLevel },
  ToggleFullText: { fullText: Schema.Boolean },
  CreateLink: {},
  ShareSheet: {},
  ShareFinished: { problem: Schema.NullOr(Schema.String) },
  CopyLink: {},
  Copied: { copied: Schema.Boolean },
  RequestStopLink: {},
  StopConfirmed: { confirmed: Schema.Boolean },
  ToggleOlderNotes: {},
  AllowNote: { noteId: Schema.String, okToShare: Schema.Boolean },
  AllowQuestion: { okToShare: Schema.Boolean },
  MutationDone: { snapshot: ShareSnapshot },
  MutationFailed: { message: Schema.String },
});

const fetchSnapshot = (api: AccountApi["Service"], articleId: string) =>
  Effect.gen(function* () {
    const [origin, links, question] = yield* Effect.all([
      api.origin,
      api.query("shares:links", { articleId }, Schema.NullOr(ShareLinksDoc)),
      api.query(
        "shares:uncheckedQuestion",
        { articleId },
        Schema.NullOr(UncheckedQuestion),
      ),
    ]);
    const notes: Array<typeof UncheckedNote.Type> = [];
    let cursor: string | null = null;
    for (;;) {
      const pageResult: typeof UncheckedNotesPage.Type = yield* api.query(
        "shares:unchecked",
        { articleId, paginationOpts: { numItems: 50, cursor } },
        UncheckedNotesPage,
      );
      notes.push(...pageResult.page);
      if (pageResult.isDone) break;
      cursor = pageResult.continueCursor;
    }
    return { origin, links, notes, question };
  });

class LoadShare extends Command.Service<LoadShare>()("ArticleShare.load", {
  args: { articleId: Schema.String },
  success: Schema.Union([Message.cases.Loaded, Message.cases.LoadFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId }: { readonly articleId: string }) =>
          fetchSnapshot(api, articleId).pipe(
            Effect.match({
              onSuccess: (snapshot) => Message.Loaded({ snapshot }),
              onFailure: ({ message }) => Message.LoadFailed({ message }),
            }),
          ),
    ),
  );
}

class CreateShareLink extends Command.Service<CreateShareLink>()(
  "ArticleShare.create",
  {
    args: {
      articleId: Schema.String,
      level: ShareLevel,
      fullText: Schema.Boolean,
    },
    success: Schema.Union([
      Message.cases.MutationDone,
      Message.cases.MutationFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          articleId,
          level,
          fullText,
        }: {
          readonly articleId: string;
          readonly level: ShareLevelType;
          readonly fullText: boolean;
        }) =>
          Effect.gen(function* () {
            yield* api.mutation(
              "shares:create",
              { articleId, level, fullText },
              Schema.String,
            );
            const snapshot = yield* fetchSnapshot(api, articleId);
            return Message.MutationDone({ snapshot });
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed(
                Message.MutationFailed({ message: error.message }),
              ),
            ),
          ),
    ),
  );
}

class StopShareLink extends Command.Service<StopShareLink>()(
  "ArticleShare.stop",
  {
    args: {
      articleId: Schema.String,
      level: ShareLevel,
    },
    success: Schema.Union([
      Message.cases.MutationDone,
      Message.cases.MutationFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          articleId,
          level,
        }: {
          readonly articleId: string;
          readonly level: ShareLevelType;
        }) =>
          Effect.gen(function* () {
            yield* api.mutation(
              "shares:stop",
              { articleId, level },
              Schema.Null,
            );
            const snapshot = yield* fetchSnapshot(api, articleId);
            return Message.MutationDone({ snapshot });
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed(
                Message.MutationFailed({ message: error.message }),
              ),
            ),
          ),
    ),
  );
}

class AllowSharedItems extends Command.Service<AllowSharedItems>()(
  "ArticleShare.allow",
  {
    args: {
      articleId: Schema.String,
      noteIds: Schema.Array(Schema.String),
      question: Schema.Boolean,
      okToShare: Schema.Boolean,
    },
    success: Schema.Union([
      Message.cases.MutationDone,
      Message.cases.MutationFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          articleId,
          noteIds,
          question,
          okToShare,
        }: {
          readonly articleId: string;
          readonly noteIds: ReadonlyArray<string>;
          readonly question: boolean;
          readonly okToShare: boolean;
        }) =>
          Effect.gen(function* () {
            yield* api.mutation(
              "shares:allow",
              {
                articleId,
                noteIds: [...noteIds],
                question,
                okToShare,
              },
              Schema.Null,
            );
            const snapshot = yield* fetchSnapshot(api, articleId);
            return Message.MutationDone({ snapshot });
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed(
                Message.MutationFailed({ message: error.message }),
              ),
            ),
          ),
    ),
  );
}

function isClipboard(
  value: unknown,
): value is { setString: (text: string) => void } {
  return (
    typeof value === "object" &&
    value !== null &&
    "setString" in value &&
    typeof value.setString === "function"
  );
}

class CopyShareUrl extends Command.Service<CopyShareUrl>()(
  "ArticleShare.copy",
  {
    args: { url: Schema.String },
    success: Message.cases.Copied,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ url }: { readonly url: string }) =>
      Native.Device.use((device) =>
        Effect.sync(() => {
          const clipboard: unknown = device.module("Clipboard");
          if (isClipboard(clipboard)) {
            clipboard.setString(url);
            return Message.Copied({ copied: true });
          }
          return Message.Copied({ copied: false });
        }),
      ),
    ),
  );
}

const ArticleShareView = Native.component({
  name: "ArticleShareView",
  props: Schema.Struct({ articleId: Schema.String, canGoBack: Schema.Boolean }),
  model: Schema.Struct({
    loading: Schema.Boolean,
    loadProblem: Schema.NullOr(Schema.String),
    snapshot: Schema.NullOr(ShareSnapshot),
    level: ShareLevel,
    fullText: Schema.Boolean,
    busy: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    copied: Schema.Boolean,
    showOlderNotes: Schema.Boolean,
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loading: true,
      loadProblem: null,
      snapshot: null,
      level: "margin",
      fullText: false,
      busy: false,
      problem: null,
      copied: false,
      showOlderNotes: false,
    }).run(LoadShare.make({ articleId: $.props.articleId })),
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    Load: ($) =>
      $.model.loading
        ? $
        : $.evolve({ loading: true, loadProblem: null, problem: null }).run(
            LoadShare.make({ articleId: $.props.articleId }),
          ),
    Loaded: ($, { snapshot }) => {
      const currentLink =
        snapshot.links !== null
          ? linkForLevel(snapshot.links, $.model.level)
          : null;
      return $.evolve({
        loading: false,
        loadProblem: null,
        snapshot,
        fullText: currentLink?.fullText ?? false,
      });
    },
    LoadFailed: ($, { message }) =>
      $.evolve({ loading: false, loadProblem: message }),
    SelectLevel: ($, { level }) => {
      if ($.model.busy || $.model.loading) return $;
      const links = $.model.snapshot?.links ?? null;
      const existing = links !== null ? linkForLevel(links, level) : null;
      return $.evolve({
        level,
        fullText: existing?.fullText ?? false,
        problem: null,
        copied: false,
      });
    },
    ToggleFullText: ($, { fullText }) => {
      if ($.model.busy || $.model.loading) return $;
      const links = $.model.snapshot?.links ?? null;
      const existing =
        links !== null ? linkForLevel(links, $.model.level) : null;
      if (existing === null) {
        return $.evolve({ fullText, problem: null });
      }
      return $.evolve({
        fullText,
        busy: true,
        problem: null,
        copied: false,
      }).run(
        CreateShareLink.make({
          articleId: $.props.articleId,
          level: $.model.level,
          fullText,
        }),
      );
    },
    CreateLink: ($) => {
      if ($.model.busy || $.model.loading) return $;
      return $.evolve({ busy: true, problem: null, copied: false }).run(
        CreateShareLink.make({
          articleId: $.props.articleId,
          level: $.model.level,
          fullText: $.model.fullText,
        }),
      );
    },
    ShareSheet: ($) => {
      if ($.model.busy || $.model.loading || $.model.snapshot?.links == null)
        return $;
      const link = linkForLevel($.model.snapshot.links, $.model.level);
      if (link === null) return $;
      const url = sharedUrl($.model.snapshot.origin, link.token);
      return $.evolve({ problem: null }).run(
        Share.Share.make({ url }).pipe(
          Command.map((outcome) =>
            Message.ShareFinished({
              problem: Result.isFailure(outcome)
                ? "Could not open the share sheet. Try copying the link instead."
                : null,
            }),
          ),
        ),
      );
    },
    ShareFinished: ($, { problem: shareProblem }) =>
      $.evolve({ problem: shareProblem }),
    CopyLink: ($) => {
      if ($.model.busy || $.model.loading || $.model.snapshot?.links == null)
        return $;
      const link = linkForLevel($.model.snapshot.links, $.model.level);
      if (link === null) return $;
      const url = sharedUrl($.model.snapshot.origin, link.token);
      return $.evolve({ problem: null, copied: false }).run(
        CopyShareUrl.make({ url }),
      );
    },
    Copied: ($, { copied }) =>
      copied
        ? $.evolve({ copied: true, problem: null }).run(
            AccessibilityInfo.Announce.make({
              announcement: "Link copied",
            }).pipe(Command.asNoop),
          )
        : $.evolve({
            copied: false,
            problem: "Could not copy the link. Use Share link instead.",
          }),
    RequestStopLink: ($) => {
      if ($.model.busy || $.model.loading) return $;
      return $.run(
        Alert.Alert.make({
          title: "Turn this link off?",
          message:
            "People who have this link will no longer be able to read it.",
          buttons: [
            { id: "cancel", text: "Cancel", style: "cancel" },
            { id: "stop", text: "Turn link off", style: "destructive" },
          ],
        }).pipe(
          Command.map((pressed) =>
            Message.StopConfirmed({
              confirmed: Result.getOrUndefined(pressed) === "stop",
            }),
          ),
        ),
      );
    },
    StopConfirmed: ($, { confirmed }) => {
      if (!confirmed || $.model.busy || $.model.loading) return $;
      return $.evolve({ busy: true, problem: null, copied: false }).run(
        StopShareLink.make({
          articleId: $.props.articleId,
          level: $.model.level,
        }),
      );
    },
    ToggleOlderNotes: ($) =>
      $.evolve({ showOlderNotes: !$.model.showOlderNotes }),
    AllowNote: ($, { noteId, okToShare }) => {
      if ($.model.busy || $.model.loading) return $;
      return $.evolve({ busy: true, problem: null }).run(
        AllowSharedItems.make({
          articleId: $.props.articleId,
          noteIds: [noteId],
          question: false,
          okToShare,
        }),
      );
    },
    AllowQuestion: ($, { okToShare }) => {
      if ($.model.busy || $.model.loading) return $;
      return $.evolve({ busy: true, problem: null }).run(
        AllowSharedItems.make({
          articleId: $.props.articleId,
          noteIds: [],
          question: true,
          okToShare,
        }),
      );
    },
    MutationDone: ($, { snapshot }) => {
      const link =
        snapshot.links !== null
          ? linkForLevel(snapshot.links, $.model.level)
          : null;
      return $.evolve({
        busy: false,
        problem: null,
        snapshot,
        fullText: link !== null ? link.fullText : $.model.fullText,
      });
    },
    MutationFailed: ($, { message }) =>
      $.evolve({ busy: false, problem: message }),
  },
  view: (h, model) => {
    const snapshot = model.snapshot;
    const links = snapshot?.links ?? null;
    const takenDown = links !== null && isTakenDown(links);
    const locked = model.busy || model.loading;
    const levels =
      links !== null
        ? ALL_LEVELS.filter(
            (option) => links.kind !== "book" || option !== "text",
          )
        : [];
    const activeLink = links !== null ? linkForLevel(links, model.level) : null;
    const asksQuestion =
      model.level === "everything" && snapshot?.question != null;
    const olderCount = (snapshot?.notes.length ?? 0) + (asksQuestion ? 1 : 0);
    const includedCount =
      (snapshot?.notes.filter((note) => note.okToShare).length ?? 0) +
      (asksQuestion && snapshot?.question?.okToShare === true ? 1 : 0);

    if (model.showOlderNotes && snapshot !== null) {
      const totalItems = snapshot.notes.length + (asksQuestion ? 1 : 0);
      return screen(h).children(
        topBar(h, {
          title: "Older notes",
          back: Message.ToggleOlderNotes(),
        }),
        screenScroll(h, { gap: 20 }).children(
          h.view.style({ gap: 8 }).children(
            h.view.style(sectionCard()).children(
              ...snapshot.notes.map((note, index) => {
                const last = index === totalItems - 1;
                return h.view
                  .key(note._id)
                  .style({
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    paddingHorizontal: 16,
                    paddingVertical: 12,
                    borderBottomWidth: last ? 0 : 1,
                    borderColor: theme.separator,
                  })
                  .children(
                    h.view
                      .style({ flex: 1, gap: 4 })
                      .children(
                        text(
                          h,
                          `${noteLabel(note)} · “${note.anchorText}”`,
                          type.footnote,
                          theme.muted,
                        ),
                        text(h, note.content, type.body, theme.ink),
                      ),
                    Switch(h, {
                      props: {
                        checked: note.okToShare,
                        disabled: locked,
                      },
                      onToggle: ({ checked }) =>
                        Message.AllowNote({
                          noteId: note._id,
                          okToShare: checked,
                        }),
                    }).style({ alignSelf: "center" }),
                  );
              }),
              asksQuestion &&
                snapshot.question !== null &&
                h.view
                  .style({
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    paddingHorizontal: 16,
                    paddingVertical: 12,
                  })
                  .children(
                    h.view
                      .style({ flex: 1, gap: 4 })
                      .children(
                        text(
                          h,
                          "Reflection question",
                          type.footnote,
                          theme.muted,
                        ),
                        text(
                          h,
                          snapshot.question.question,
                          type.body,
                          theme.ink,
                        ),
                      ),
                    Switch(h, {
                      props: {
                        checked: snapshot.question.okToShare,
                        disabled: locked,
                      },
                      onToggle: ({ checked }) =>
                        Message.AllowQuestion({ okToShare: checked }),
                    }).style({ alignSelf: "center" }),
                  ),
            ),
            text(
              h,
              "These can quote your other notes or name other articles you have. Read a note, then turn it on to include it in every link to this article.",
              { ...type.footnote, paddingHorizontal: 16 },
              theme.muted,
            ),
          ),
          model.problem !== null &&
            h.view.style({ ...sectionCard(), padding: 16 }).children(
              problem(h, model.problem, {
                onPress: Message.Load(),
                disabled: locked,
              }),
            ),
        ),
      );
    }

    return screen(h).children(
      topBar(h, {
        title: "Share",
        ...(h.props.canGoBack ? { back: Message.Back() } : {}),
      }),
      screenScroll(h, { gap: 20 }).children(
        model.loading &&
          snapshot === null &&
          h.view
            .style({
              ...sectionCard(),
              paddingHorizontal: 16,
              paddingVertical: 8,
            })
            .children(loading(h, "Checking your links…")),
        model.loadProblem !== null &&
          h.view
            .style({ ...sectionCard(), padding: 16 })
            .children(
              problem(h, model.loadProblem, { onPress: Message.Load() }),
            ),
        !model.loading &&
          model.loadProblem === null &&
          snapshot !== null &&
          links === null &&
          h.view
            .style({ ...sectionCard(), padding: 16 })
            .children(
              text(
                h,
                "This article has no text to share yet.",
                type.body,
                theme.ink,
              ),
            ),
        !model.loading &&
          model.loadProblem === null &&
          snapshot !== null &&
          links !== null &&
          takenDown &&
          h.view
            .style({ ...sectionCard(), padding: 16 })
            .children(
              text(
                h,
                "The person who runs this site took the shared page down, so its links are off.",
                type.body,
                theme.ink,
              ),
            ),
        model.loadProblem === null &&
          snapshot !== null &&
          links !== null &&
          !takenDown &&
          h.view.style({ gap: 20 }).children(
            h.view.style({ gap: 8 }).children(
              h.view.style(sectionCard()).children(
                ...levels.map((option, index) => {
                  const selected = option === model.level;
                  const hasLink = linkForLevel(links, option) !== null;
                  const last = index === levels.length - 1;
                  const rowTitle = `${levelTitle(option)}${hasLink ? " · link on" : ""}`;
                  return Pressable(h, {
                    props: {
                      disabled: locked,
                      pressedStyle: { backgroundColor: theme.lit },
                    },
                    onPress: Message.SelectLevel({ level: option }),
                  })
                    .key(option)
                    .prop("accessible", true)
                    .prop("role", "radio")
                    .prop(
                      "accessibilityLabel",
                      `${rowTitle}, ${levelDetail(option)}`,
                    )
                    .prop("accessibilityState", {
                      selected,
                      disabled: locked,
                    })
                    .style({
                      flexDirection: "row",
                      alignItems: "flex-start",
                      gap: 12,
                      paddingHorizontal: 16,
                      paddingVertical: 14,
                      borderBottomWidth: last ? 0 : 1,
                      borderColor: theme.separator,
                    })
                    .children(
                      symbol(h, selected ? "checkmark.circle.fill" : "circle", {
                        size: 20,
                        color: theme.muted,
                      }),
                      h.view
                        .style({ flex: 1, gap: 3 })
                        .children(
                          text(h, rowTitle, type.body, theme.ink),
                          text(
                            h,
                            levelDetail(option),
                            type.footnote,
                            theme.muted,
                          ),
                        ),
                    );
                }),
              ),
              text(
                h,
                reachDescription(links.kind),
                { ...type.footnote, paddingHorizontal: 16 },
                theme.muted,
              ),
            ),
            links.kind === "article" &&
              h.view.style({ gap: 8 }).children(
                h.view
                  .style({
                    ...sectionCard(),
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 12,
                    paddingHorizontal: 16,
                    paddingVertical: 12,
                  })
                  .children(
                    h.view
                      .style({ flex: 1 })
                      .children(
                        text(
                          h,
                          "I wrote this, or I have permission to republish it",
                          type.body,
                          theme.ink,
                        ),
                      ),
                    Switch(h, {
                      props: {
                        checked: model.fullText,
                        disabled: locked,
                      },
                      onToggle: ({ checked }) =>
                        Message.ToggleFullText({ fullText: checked }),
                    }).style({ alignSelf: "center" }),
                  ),
                text(
                  h,
                  model.fullText
                    ? "The link shows the full text."
                    : "The link shows the opening and sends people to the original for the rest.",
                  { ...type.footnote, paddingHorizontal: 16 },
                  theme.muted,
                ),
              ),
            model.level !== "text" &&
              olderCount > 0 &&
              group(h, {
                id: "older-notes",
                rows: [
                  {
                    id: "older-notes-link",
                    title: `${includedCount} of ${olderCount} older ${olderCount === 1 ? "note" : "notes"} included`,
                    onPress: Message.ToggleOlderNotes(),
                  },
                ],
              }),
            h.view.style(sectionCard()).children(
              activeLink === null
                ? Pressable(h, {
                    props: {
                      disabled: locked,
                      pressedStyle: { backgroundColor: theme.lit },
                    },
                    onPress: Message.CreateLink(),
                  })
                    .prop("accessible", true)
                    .prop("role", "button")
                    .prop(
                      "accessibilityLabel",
                      model.busy ? "Creating link…" : "Create link",
                    )
                    .style({
                      minHeight: 52,
                      paddingHorizontal: 16,
                      justifyContent: "center",
                    })
                    .children(
                      text(
                        h,
                        model.busy ? "Creating link…" : "Create link",
                        type.body,
                        model.busy ? theme.muted : theme.ink,
                      ),
                    )
                : h.view.children(
                    Pressable(h, {
                      props: {
                        disabled: locked,
                        pressedStyle: { backgroundColor: theme.lit },
                      },
                      onPress: Message.ShareSheet(),
                    })
                      .prop("accessible", true)
                      .prop("role", "button")
                      .prop("accessibilityLabel", "Share link")
                      .style({
                        minHeight: 52,
                        paddingHorizontal: 16,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 12,
                        borderBottomWidth: 1,
                        borderColor: theme.separator,
                      })
                      .children(
                        symbol(h, "square.and.arrow.up", {
                          size: 18,
                          color: model.busy ? theme.muted : theme.ink,
                        }),
                        text(
                          h,
                          "Share link",
                          type.body,
                          model.busy ? theme.muted : theme.ink,
                        ),
                      ),
                    Pressable(h, {
                      props: {
                        disabled: locked,
                        pressedStyle: { backgroundColor: theme.lit },
                      },
                      onPress: Message.CopyLink(),
                    })
                      .prop("accessible", true)
                      .prop("role", "button")
                      .prop("accessibilityLabel", "Copy link")
                      .style({
                        minHeight: 52,
                        paddingHorizontal: 16,
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                        borderBottomWidth: 1,
                        borderColor: theme.separator,
                      })
                      .children(
                        h.view
                          .style({
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 12,
                          })
                          .children(
                            symbol(h, "link", {
                              size: 18,
                              color: model.busy ? theme.muted : theme.ink,
                            }),
                            text(
                              h,
                              "Copy link",
                              type.body,
                              model.busy ? theme.muted : theme.ink,
                            ),
                          ),
                        model.copied &&
                          text(h, "Copied", type.subheadline, theme.muted),
                      ),
                    Pressable(h, {
                      props: {
                        disabled: locked,
                        pressedStyle: { backgroundColor: theme.lit },
                      },
                      onPress: Message.RequestStopLink(),
                    })
                      .prop("accessible", true)
                      .prop("role", "button")
                      .prop("accessibilityLabel", "Turn link off")
                      .style({
                        minHeight: 52,
                        paddingHorizontal: 16,
                        justifyContent: "center",
                      })
                      .children(
                        text(
                          h,
                          model.busy ? "Turning link off…" : "Turn link off",
                          type.body,
                          model.busy ? theme.muted : theme.loud,
                        ),
                      ),
                  ),
              model.problem !== null &&
                h.view
                  .style({
                    padding: 16,
                    borderTopWidth: 1,
                    borderColor: theme.separator,
                  })
                  .children(
                    problem(h, model.problem, {
                      onPress: Message.Load(),
                      disabled: locked,
                    }),
                  ),
            ),
          ),
      ),
    );
  },
});

export const ArticleShareScreen = Component.provide(
  ArticleShareView,
  Layer.mergeAll(
    LoadShare.layer,
    CreateShareLink.layer,
    StopShareLink.layer,
    AllowSharedItems.layer,
    CopyShareUrl.layer,
  ),
);
