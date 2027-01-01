import { Native } from "@effect/ui-native";
import {
  Appearance,
  Button,
  Modal,
  SafeArea,
  VirtualList,
} from "@effect/ui-native/kit";
import { Effect, Layer, Schema, Stream, SubscriptionRef } from "effect";
import { Command, Component, Router, Subscription } from "effect/ui";
import { AccountStatus } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import {
  DEFAULT_READING_APPEARANCE,
  ReadingAppearance,
  readingPalette,
} from "../../reader/appearance/ReadingAppearance";
import { ReadingAppearancePanel } from "../../reader/appearance/ReadingAppearancePanel";
import { ReadingAppearanceSession } from "../../reader/appearance/ReadingAppearanceSession";
import { alert, button, caption, heading, page, scrollBody } from "../kit";
import {
  ChangeArticle,
  KeepAppearance,
  KeepDownload,
  KeepDraft,
  UnlockDownloads,
  LoadArticle,
  OpenLink,
  ReloadMarks,
  SavePlace,
} from "./ArticleCommands";
import type { TextBlock } from "./ArticleContent";
import { type Change, LoadedArticle } from "./ArticleData";
import { Message } from "./ArticleMessage";
import { blockRow, marksOn } from "./ArticleRows";
import { paragraphSheet } from "./ArticleSheet";
import { uuid } from "./ArticleSource";

const IDLE_LIMIT_MS = 60_000;

const Model = Schema.Struct({
  article: Schema.NullOr(LoadedArticle),
  loading: Schema.Boolean,
  unavailable: Schema.NullOr(AccountStatus),
  missing: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
  percent: Schema.Finite,
  paragraph: Schema.Finite,
  moved: Schema.Boolean,
  activeMs: Schema.Finite,
  movedAt: Schema.Finite,
  unsaved: Schema.Boolean,
  open: Schema.NullOr(Schema.Finite),
  drafts: Schema.Record(Schema.String, Schema.String),
  noteKeys: Schema.Record(Schema.String, Schema.String),
  busy: Schema.Boolean,
  showingAppearance: Schema.Boolean,
  locked: Schema.Boolean,
  downloaded: Schema.Boolean,
  downloading: Schema.Boolean,
  downloadProblem: Schema.NullOr(Schema.String),
  appearance: ReadingAppearance,
  scheme: Schema.Literals(["light", "dark"]),
});
type Model = typeof Model.Type;

const Props = Schema.Struct({
  articleId: Schema.String,
  canGoBack: Schema.Boolean,
  active: Schema.Boolean,
});

const fresh = {
  article: null,
  loading: true,
  unavailable: null,
  missing: false,
  problem: null,
  percent: 0,
  paragraph: 0,
  moved: false,
  activeMs: 0,
  movedAt: 0,
  unsaved: false,
  open: null,
  busy: false,
  showingAppearance: false,
  locked: false,
  downloaded: false,
  downloading: false,
  downloadProblem: null,
};

const textBlock = (
  article: LoadedArticle,
  index: number,
): TextBlock | undefined =>
  article.blocks.find(
    (block): block is TextBlock =>
      block.kind === "text" && block.index === index,
  );

const openBlock = (model: Model) =>
  model.article !== null && model.open !== null
    ? textBlock(model.article, model.open)
    : undefined;

const draftKey = (model: Model) =>
  `${model.article?.unitIndex ?? 0}:${model.open}`;

const OFFLINE_HIGHLIGHT = "You are offline. Highlights need a connection.";
const OFFLINE_NOTE =
  "You are offline. Notes need a connection. Your words stay here.";
const DRAFT_NOT_KEPT =
  "Your words could not be saved on this device. Copy them before you leave.";

const keepDraft = (
  articleId: string,
  article: LoadedArticle,
  paragraphIndex: number,
  words: string,
) =>
  KeepDraft.make({
    articleId,
    unitIndex: article.unitIndex,
    paragraphIndex,
    words,
  });

const place = (articleId: string, article: LoadedArticle, model: Model) => ({
  visit: {
    articleId,
    visitId: article.visitId,
    startedAt: article.startedAt,
  },
  unitIndex: article.unitIndex,
  percent: model.percent,
  paragraphIndex: model.paragraph,
  activeMs: model.activeMs,
});

const watchAppearance = Subscription.make(
  "article-appearance",
  Stream.unwrap(
    Effect.map(ReadingAppearanceSession, (ref) =>
      SubscriptionRef.changes(ref).pipe(
        Stream.map((appearance) => Message.AppearanceObserved({ appearance })),
      ),
    ),
  ),
);

function changeCommand(articleId: string, model: Model, next: Change) {
  if (model.article === null || model.busy) return undefined;
  return ChangeArticle.make({
    ...place(articleId, model.article, model),
    change: next,
  });
}

const saving = { busy: true, problem: null };

function finishedAfter(action: string, finished: boolean): boolean {
  if (action === "Finish" || action === "Archive") return true;
  return action === "Restore" ? false : finished;
}

const View = Native.component({
  name: "ArticleScreen",
  props: Props,
  model: Model,
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      ...fresh,
      drafts: {},
      noteKeys: {},
      appearance: DEFAULT_READING_APPEARANCE,
      scheme: "light",
    }).run(LoadArticle.make({ articleId: $.props.articleId, unitIndex: null })),
  onPropsChange: (props, previous) => {
    if (props.articleId !== previous.articleId) return Message.Retry();
    return props.active && !previous.active ? Message.Returned() : undefined;
  },
  update: {
    Retry: ($) =>
      $.evolve({ ...fresh }).run(
        LoadArticle.make({
          articleId: $.props.articleId,
          unitIndex: $.model.article?.unitIndex ?? null,
        }),
      ),
    Answered: ($, { outcome }) => {
      switch (outcome._tag) {
        case "Loaded":
          return $.evolve({
            loading: false,
            article: outcome.article,
            downloaded: outcome.downloaded,
            drafts: { ...outcome.drafts, ...$.model.drafts },
            percent: outcome.article.percent,
            paragraph: outcome.article.resumeAt,
          });
        case "Locked":
          return $.evolve({ loading: false, locked: true });
        case "Missing":
          return $.evolve({ loading: false, missing: true });
        case "Unavailable":
          return $.evolve({ loading: false, unavailable: outcome.status });
        case "Failed":
          return $.evolve({ loading: false, problem: outcome.message });
      }
    },
    Scrolled: ($, { first, last, atEnd, scrolling }) => {
      const { article, movedAt, activeMs, moved } = $.model;
      if (article === null || article.offline) return $;
      if (!scrolling && !moved) return $;
      const now = Date.now();
      const spent = movedAt === 0 ? 0 : Math.min(now - movedAt, IDLE_LIMIT_MS);
      const count = article.blocks.length;
      const percent = atEnd
        ? 100
        : Math.min(100, Math.round((Math.min(last, count) / count) * 100));
      const further = percent >= $.model.percent;
      const top = article.blocks
        .slice(Math.max(0, first - 1))
        .find((block) => block.kind === "text");
      const next = $.evolve({
        moved: true,
        movedAt: now,
        activeMs: activeMs + spent,
        percent: further ? percent : $.model.percent,
        paragraph:
          further && top?.kind === "text" ? top.index : $.model.paragraph,
        unsaved: scrolling || $.model.unsaved,
      });
      if (scrolling) return next;
      return next.run(
        SavePlace.make(place($.props.articleId, article, next.model)),
      );
    },
    Saved: ($, { ok }) => (ok ? $.evolve({ unsaved: false }) : $),
    Returned: ($) =>
      $.model.article === null || $.model.article.offline
        ? $
        : $.run(
            ReloadMarks.make({
              articleId: $.props.articleId,
              unitIndex: $.model.article.unitIndex,
            }),
          ),
    Reloaded: ($, { unitIndex, marks, notes }) => {
      const { article } = $.model;
      if (article === null || article.unitIndex !== unitIndex) return $;
      return $.evolve({
        article: {
          ...article,
          marks: marks ?? article.marks,
          notes: notes ?? article.notes,
        },
      });
    },
    Back: ($) => {
      const { article, unsaved } = $.model;
      const leave = Router.Back.make().pipe(Command.asNoop);
      return article !== null && unsaved
        ? $.run(SavePlace.make(place($.props.articleId, article, $.model))).run(
            leave,
          )
        : $.run(leave);
    },
    Go: ($, { to }) => {
      const params = { articleId: $.props.articleId };
      const route = {
        ask: () => AppRoute.ArticleAsk({ params }),
        margin: () => AppRoute.ArticleMargin({ params }),
        reflect: () => AppRoute.ArticleReflect({ params }),
        share: () => AppRoute.ArticleShare({ params }),
        listen: () => AppRoute.ArticleListen({ params }),
        "sign-in": () => AppRoute.SignIn(),
        downloads: () => AppRoute.Downloads(),
      }[to]();
      return $.run(Router.push(AppRoute, route).pipe(Command.asNoop));
    },
    Turned: ($, { unitIndex }) =>
      $.model.busy
        ? $
        : $.evolve({ ...fresh }).run(
            LoadArticle.make({ articleId: $.props.articleId, unitIndex }),
          ),
    Opened: ($, { index }) => $.evolve({ open: index, problem: null }),
    Closed: ($) => {
      const { article, open } = $.model;
      const next = $.evolve({ open: null, problem: null });
      const words = $.model.drafts[draftKey($.model)];
      return article === null || open === null || words === undefined
        ? next
        : next.run(keepDraft($.props.articleId, article, open, words));
    },
    DraftKept: ($, { ok }) => (ok ? $ : $.evolve({ problem: DRAFT_NOT_KEPT })),
    Unlock: ($) =>
      $.evolve({ locked: false, loading: true }).run(UnlockDownloads.make({})),
    Download: ($, { keep }) =>
      $.model.downloading
        ? $
        : $.evolve({ downloading: true, downloadProblem: null }).run(
            KeepDownload.make({ articleId: $.props.articleId, keep }),
          ),
    Downloaded: ($, { keep, problem }) =>
      $.evolve({
        downloading: false,
        downloadProblem: problem,
        downloaded: problem === null ? keep : $.model.downloaded,
      }),
    Typed: ($, { words }) =>
      $.evolve({
        drafts: { ...$.model.drafts, [draftKey($.model)]: words },
        noteKeys: { ...$.model.noteKeys, [draftKey($.model)]: "" },
      }),
    Highlight: ($) => {
      const block = openBlock($.model);
      if (!block) return $;
      if ($.model.article?.offline)
        return $.evolve({ problem: OFFLINE_HIGHLIGHT });
      const command = changeCommand($.props.articleId, $.model, {
        _tag: "Highlight",
        text: block.text,
        paragraphIndex: block.index,
      });
      return command ? $.evolve(saving).run(command) : $;
    },
    Clear: ($) => {
      const block = openBlock($.model);
      if (!block) return $;
      if ($.model.article?.offline)
        return $.evolve({ problem: OFFLINE_HIGHLIGHT });
      const command = changeCommand($.props.articleId, $.model, {
        _tag: "Clear",
        highlightIds: marksOn(block, $.model.article?.marks ?? []).map(
          (mark) => mark._id,
        ),
      });
      return command ? $.evolve(saving).run(command) : $;
    },
    SaveNote: ($) => {
      const block = openBlock($.model);
      const words = ($.model.drafts[draftKey($.model)] ?? "").trim();
      const { article } = $.model;
      if (!block || !words || !article) return $;
      const keep = keepDraft($.props.articleId, article, block.index, words);
      if (article.offline) return $.evolve({ problem: OFFLINE_NOTE }).run(keep);
      const key = draftKey($.model);
      const held = $.model.noteKeys[key] ?? "";
      const clientKey = held === "" ? uuid() : held;
      const command = changeCommand($.props.articleId, $.model, {
        _tag: "Note",
        selectedText: block.text,
        words,
        paragraphIndex: block.index,
        clientKey,
      });
      return command
        ? $.evolve({
            ...saving,
            noteKeys: { ...$.model.noteKeys, [key]: clientKey },
          })
            .run(keep)
            .run(command)
        : $;
    },
    ToggleLove: ($) => {
      const command = changeCommand($.props.articleId, $.model, {
        _tag: "Love",
        loved: !$.model.article?.loved,
      });
      return command ? $.evolve(saving).run(command) : $;
    },
    Finish: ($) => {
      const command = changeCommand($.props.articleId, $.model, {
        _tag: "Finish",
      });
      return command ? $.evolve(saving).run(command) : $;
    },
    ToggleArchive: ($) => {
      const command = changeCommand($.props.articleId, $.model, {
        _tag: $.model.article?.finished ? "Restore" : "Archive",
      });
      return command ? $.evolve(saving).run(command) : $;
    },
    Changed: ($, { result }) => {
      const { article, drafts } = $.model;
      if (article === null) return $.evolve({ busy: false });
      if (result.problem !== null)
        return $.evolve({ busy: false, problem: result.problem });
      const done = result.change;
      const key =
        done._tag === "Note"
          ? `${article.unitIndex ?? 0}:${done.paragraphIndex}`
          : null;
      const sent =
        done._tag === "Note" &&
        key !== null &&
        drafts[key]?.trim() === done.words;
      const next = $.evolve({
        busy: false,
        noteKeys:
          key !== null ? { ...$.model.noteKeys, [key]: "" } : $.model.noteKeys,
        drafts: sent ? { ...drafts, [key]: "" } : drafts,
        article: {
          ...article,
          marks: result.marks ?? article.marks,
          notes: result.notes ?? article.notes,
          loved: done._tag === "Love" ? done.loved : article.loved,
          finished: finishedAfter(done._tag, article.finished),
        },
      });
      return done._tag === "Note" && key !== null
        ? next.run(
            keepDraft(
              $.props.articleId,
              article,
              done.paragraphIndex,
              sent ? "" : (drafts[key] ?? ""),
            ),
          )
        : next;
    },
    ShowAppearance: ($, { open }) => $.evolve({ showingAppearance: open }),
    AppearancePicked: ($, { appearance }) =>
      $.evolve({ appearance }).run(
        KeepAppearance.make({ appearance }).pipe(Command.asNoop),
      ),
    AppearanceObserved: ($, { appearance }) => $.evolve({ appearance }),
    SchemeChanged: ($, { scheme }) => $.evolve({ scheme }),
    Link: ($, { url }) => $.run(OpenLink(url)),
  },
  subscriptions: () => [
    watchAppearance,
    Appearance.onChange((scheme) => Message.SchemeChanged({ scheme })),
  ],
  view: (h, model) => {
    const { article, appearance } = model;
    const palette = readingPalette(appearance.theme, model.scheme);
    const back = h.props.canGoBack && button(h, "Back", Message.Back());

    if (article === null) {
      return page(h).children(
        scrollBody(h).children(
          back,
          model.loading && caption(h, "Opening the article…"),
          model.missing && heading(h, "This article is gone"),
          model.unavailable === "signed_out" &&
            button(h, "Sign in", Message.Go({ to: "sign-in" }), {
              primary: true,
            }),
          model.unavailable === "no_server" &&
            caption(h, "Connect your account to read this."),
          model.unavailable === "offline" &&
            alert(h, "Could not reach your server."),
          model.problem !== null && alert(h, model.problem),
          model.locked &&
            caption(h, "Your downloads are locked while you are offline."),
          model.locked &&
            button(h, "Unlock my downloads", Message.Unlock(), {
              primary: true,
            }),
          model.unavailable === "offline" &&
            button(h, "Downloaded articles", Message.Go({ to: "downloads" })),
          (model.unavailable !== null || model.problem !== null) &&
            button(h, "Try again", Message.Retry()),
        ),
      );
    }

    const tool = (label: string, message: Message, disabled = false) =>
      Button(h, {
        props: { label, bezel: "plain", tint: palette.ink, disabled },
        onActivate: message,
      });
    const quiet = (text: string) =>
      h.text.style({ color: palette.ink, fontSize: 14 }).children(text);
    const unit = article.unitIndex;
    const turns =
      unit !== null &&
      article.unitCount > 1 &&
      h.view
        .style({ flexDirection: "row", justifyContent: "space-between" })
        .children(
          tool(
            "Previous part",
            Message.Turned({ unitIndex: unit - 1 }),
            unit === 0,
          ),
          tool(
            "Next part",
            Message.Turned({ unitIndex: unit + 1 }),
            unit >= article.unitCount - 1,
          ),
        );
    const keys = [
      "head",
      ...article.blocks.map((_, at) => `block-${unit ?? 0}-${at}`),
      "foot",
    ];
    const resume = article.blocks.findIndex(
      (block) => block.kind === "text" && block.index === article.resumeAt,
    );
    const open =
      model.open === null ? undefined : textBlock(article, model.open);

    const row = (at: number) => {
      if (at === 0) {
        return h.view
          .style({ gap: 10, paddingVertical: 16 })
          .children(
            h.text
              .prop("role", "heading")
              .style({ color: palette.ink, fontSize: 30, fontWeight: "700" })
              .children(article.title),
            article.author !== null && quiet(article.author),
            article.unitTitle !== null && quiet(article.unitTitle),
            turns,
            article.offline &&
              quiet(
                "Offline copy. Highlights and notes need a connection, and pictures are not included.",
              ),
            article.offline && tool("Try again", Message.Retry()),
            model.downloadProblem !== null && alert(h, model.downloadProblem),
            article.blocks.length === 0 &&
              quiet("There is no readable text in this article."),
          );
      }
      const block = article.blocks[at - 1];
      if (block) {
        return blockRow(h, {
          articleId: h.props.articleId,
          unitIndex: unit,
          block,
          marks: article.marks,
          notes: article.notes,
          appearance,
          ink: palette.ink,
        });
      }
      return h.view
        .style({ gap: 12, paddingVertical: 24 })
        .children(
          turns,
          !article.offline &&
            unit === null &&
            tool(
              article.finished ? "Finished" : "Mark finished",
              Message.Finish(),
              model.busy || article.finished,
            ),
          !article.offline &&
            tool(
              article.loved ? "Loved. Undo" : "Love",
              Message.ToggleLove(),
              model.busy,
            ),
          !article.offline &&
            tool(
              article.finished ? "Put back in queue" : "Archive",
              Message.ToggleArchive(),
              model.busy,
            ),
          model.problem !== null && alert(h, model.problem),
          !article.offline && tool("Reflect", Message.Go({ to: "reflect" })),
        );
    };

    return SafeArea(h)
      .style({ flex: 1, backgroundColor: palette.page })
      .children(
        h.view
          .style({
            flexDirection: "row",
            justifyContent: "space-between",
            paddingHorizontal: 12,
          })
          .children(
            h.props.canGoBack && tool("Back", Message.Back()),
            model.downloaded
              ? tool(
                  "Remove download",
                  Message.Download({ keep: false }),
                  model.downloading,
                )
              : !article.offline &&
                  tool(
                    model.downloading ? "Downloading…" : "Download",
                    Message.Download({ keep: true }),
                    model.downloading,
                  ),
            tool("Appearance", Message.ShowAppearance({ open: true })),
          ),
        VirtualList(h, {
          key: `article-list-${unit ?? 0}`,
          props: {
            keys,
            itemSize: 90,
            initialCount: 16,
            overscan: 4,
            ...(resume > 0
              ? {
                  scrollTo: {
                    target: { _tag: "Index", index: resume + 1 },
                    align: "start",
                    id: article.visitId,
                  },
                }
              : {}),
          },
          onEmit: ({ first, last, atEnd, scrolling }) =>
            Message.Scrolled({ first, last, atEnd, scrolling }),
          view: (list) =>
            list.list(h.scroll.style({ flex: 1 })).children(
              ...list.items.map((at) =>
                list
                  .item({
                    element: h.view
                      .key(keys[at] ?? "foot")
                      .style({ paddingHorizontal: 24 }),
                    index: at,
                  })
                  .children(row(at)),
              ),
            ),
        }),
        !article.offline &&
          h.view
            .style({
              flexDirection: "row",
              justifyContent: "space-around",
              borderTopWidth: 1,
              borderColor: palette.ink,
            })
            .children(
              tool("Ask", Message.Go({ to: "ask" })),
              tool("Margin", Message.Go({ to: "margin" })),
              tool("Listen", Message.Go({ to: "listen" })),
              tool("Share", Message.Go({ to: "share" })),
            ),
        open &&
          paragraphSheet(h, {
            block: open,
            marks: article.marks,
            notes: article.notes,
            draft: model.drafts[draftKey(model)] ?? "",
            busy: model.busy,
            problem: model.problem,
          }),
        model.showingAppearance &&
          Modal(h, {
            presentationStyle: "pageSheet",
            animationType: "slide",
            onRequestClose: Message.ShowAppearance({ open: false }),
          }).children(
            SafeArea(h)
              .style({ flex: 1, backgroundColor: palette.page })
              .children(
                tool("Done", Message.ShowAppearance({ open: false })),
                ReadingAppearancePanel(h, {
                  key: "article-appearance",
                  props: { appearance },
                  onEmit: ({ appearance }) =>
                    Message.AppearancePicked({ appearance }),
                }),
              ),
          ),
      );
  },
});

export const ArticleScreen = Component.provide(
  View,
  Layer.mergeAll(
    LoadArticle.layer,
    ChangeArticle.layer,
    ReloadMarks.layer,
    SavePlace.layer,
    UnlockDownloads.layer,
    KeepDownload.layer,
    KeepDraft.layer,
  ),
);
