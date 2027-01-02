import { Native } from "@effect/ui-native";
import { Alert, Pressable, RefreshControl } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import { AppRoute } from "../../app/Routes";
import {
  emptyState,
  loading,
  problem,
  screenScroll,
  symbol,
  text,
  textButton,
  title,
  topBar,
  edgeScreen,
  tabBarClearance,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { noteHtml } from "./noteMarkup";
import { serif, type } from "../../ui/type";
import {
  ArticleHeader,
  answerLabel,
  fetchArticleHeaders,
  hostOf,
} from "./noteText";
import {
  capsuleSearch,
  deskButton,
  editorSheet,
  formSection,
  groupDay,
  markColor,
  penned,
  quoteText,
  stamp,
} from "./paper";
import { firstText } from "../../firstText";
import {
  cancelQueuedLocal,
  enqueueOperations,
  flushAccountWrites,
  isQueuedNoteId,
  queuedNoteId,
  resolveQueuedNote,
  type QueuedOperation,
} from "../../sync/AccountWriteQueue";
import { uuid } from "../article/ArticleSource";

const NotePreview = Schema.Struct({
  _id: Schema.String,
  articleId: Schema.String,
  selectedText: Schema.String,
  contentPlain: Schema.String,
  createdAt: Schema.Finite,
  updatedAt: Schema.Finite,
});

const HighlightRow = Schema.Struct({
  _id: Schema.String,
  articleId: Schema.String,
  kind: Schema.String,
  color: Schema.optionalKey(Schema.NullOr(Schema.String)),
  text: Schema.String,
  createdAt: Schema.Finite,
});

const AnswerAnnotation = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  fallacyName: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const AnswerPreview = Schema.Struct({
  _id: Schema.String,
  articleId: Schema.String,
  mode: Schema.String,
  selection: Schema.String,
  question: Schema.optionalKey(Schema.NullOr(Schema.String)),
  preview: Schema.String,
  keptAt: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  updatedAt: Schema.Finite,
  annotation: Schema.optionalKey(Schema.NullOr(AnswerAnnotation)),
});

const NotePage = Schema.Struct({
  page: Schema.Array(NotePreview),
  isDone: Schema.Boolean,
  continueCursor: Schema.String,
});

const HighlightPage = Schema.Struct({
  page: Schema.Array(HighlightRow),
  isDone: Schema.Boolean,
  continueCursor: Schema.String,
});

const AnswerPage = Schema.Struct({
  page: Schema.Array(AnswerPreview),
  isDone: Schema.Boolean,
  continueCursor: Schema.String,
});

const SearchHit = Schema.Struct({
  kind: Schema.String,
  id: Schema.String,
  articleId: Schema.String,
  articleTitle: Schema.String,
  text: Schema.String,
  quote: Schema.String,
});

const TranscriptTurn = Schema.Struct({
  role: Schema.String,
  content: Schema.String,
});

const AnswerTranscript = Schema.Struct({
  _id: Schema.String,
  question: Schema.optionalKey(Schema.NullOr(Schema.String)),
  turns: Schema.Array(TranscriptTurn),
  legacyOversized: Schema.optionalKey(Schema.Boolean),
});

const ArticleOption = Schema.Struct({
  _id: Schema.String,
  title: Schema.String,
});

const UpNextPage = Schema.Struct({
  page: Schema.Array(ArticleOption),
});

const DeleteTarget = Schema.Struct({
  kind: Schema.Literals(["note", "answer"]),
  id: Schema.String,
});

const Message = UiSchema.TaggedEnum({
  Load: {},
  Returned: {},
  Loaded: {
    notes: Schema.Array(NotePreview),
    notesCursor: Schema.NullOr(Schema.String),
    notesDone: Schema.Boolean,
    marks: Schema.Array(HighlightRow),
    marksCursor: Schema.NullOr(Schema.String),
    marksDone: Schema.Boolean,
    answers: Schema.Array(AnswerPreview),
    answersCursor: Schema.NullOr(Schema.String),
    answersDone: Schema.Boolean,
    headers: Schema.Array(ArticleHeader),
    append: Schema.Boolean,
  },
  LoadFailed: { message: Schema.String, append: Schema.Boolean },
  LoadMore: {},
  ChangeQuery: { value: Schema.String },
  ClearQuery: {},
  SearchDone: { query: Schema.String, hits: Schema.Array(SearchHit) },
  SearchFailed: { query: Schema.String, message: Schema.String },
  RetrySearch: {},
  ToggleAnswer: { threadId: Schema.String },
  RetryAnswerBody: { threadId: Schema.String },
  AnswerBodyLoaded: {
    threadId: Schema.String,
    transcript: Schema.NullOr(AnswerTranscript),
  },
  AnswerBodyFailed: { threadId: Schema.String, message: Schema.String },
  AskDelete: { target: DeleteTarget },
  DeleteDecision: { target: DeleteTarget, confirmed: Schema.Boolean },
  Deleted: { target: DeleteTarget },
  DeleteFailed: { target: DeleteTarget, message: Schema.String },
  StartCompose: {},
  CancelCompose: {},
  ArticlesLoaded: { articles: Schema.Array(ArticleOption) },
  ArticlesFailed: { message: Schema.String },
  PickArticle: { articleId: Schema.String },
  ChangeQuote: { value: Schema.String },
  ChangeDraft: { value: Schema.String },
  SaveNewNote: {},
  NewNoteSaved: {
    noteId: Schema.String,
    queued: Schema.optionalKey(Schema.Boolean),
    localNote: Schema.optionalKey(NotePreview),
  },
  NewNoteFailed: { message: Schema.String },
  OpenNote: { noteId: Schema.String },
  OpenArticle: { articleId: Schema.String },
  ShowMap: {},
  Back: {},
});

export const NotesListEvents = UiSchema.TaggedEnum({ ShowMap: {} });

class LoadNotes extends Command.Service<LoadNotes>()("Notes.load", {
  args: {
    notesCursor: Schema.NullOr(Schema.String),
    notesDone: Schema.Boolean,
    marksCursor: Schema.NullOr(Schema.String),
    marksDone: Schema.Boolean,
    answersCursor: Schema.NullOr(Schema.String),
    answersDone: Schema.Boolean,
    knownArticleIds: Schema.Array(Schema.String),
    append: Schema.Boolean,
  },
  success: Schema.Union([Message.cases.Loaded, Message.cases.LoadFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          notesCursor,
          notesDone,
          marksCursor,
          marksDone,
          answersCursor,
          answersDone,
          knownArticleIds,
          append,
        }) =>
          Effect.gen(function* () {
            yield* flushAccountWrites(api);
            const notesEffect = notesDone
              ? Effect.succeed({
                  page: [],
                  isDone: true,
                  continueCursor: notesCursor ?? "",
                })
              : api.query(
                  "userNotes:listPreviews",
                  { paginationOpts: { numItems: 25, cursor: notesCursor } },
                  NotePage,
                );
            const marksEffect = marksDone
              ? Effect.succeed({
                  page: [],
                  isDone: true,
                  continueCursor: marksCursor ?? "",
                })
              : api.query(
                  "highlights:listMine",
                  { paginationOpts: { numItems: 25, cursor: marksCursor } },
                  HighlightPage,
                );
            const answersEffect = answersDone
              ? Effect.succeed({
                  page: [],
                  isDone: true,
                  continueCursor: answersCursor ?? "",
                })
              : api.query(
                  "companionThreads:listKeptPreviews",
                  { paginationOpts: { numItems: 25, cursor: answersCursor } },
                  AnswerPage,
                );
            const [notesPage, marksPage, answersPage] = yield* Effect.all(
              [notesEffect, marksEffect, answersEffect],
              { concurrency: 3 },
            );
            const known = new Set(knownArticleIds);
            const missingIds = [
              ...notesPage.page.map((row) => row.articleId),
              ...marksPage.page.map((row) => row.articleId),
              ...answersPage.page.map((row) => row.articleId),
            ].filter((id) => !known.has(id));
            const headers =
              missingIds.length > 0
                ? yield* fetchArticleHeaders(missingIds).pipe(
                    Effect.provideService(AccountApi, api),
                    Effect.orElseSucceed(() => []),
                  )
                : [];
            return Message.Loaded({
              notes: notesPage.page,
              notesCursor: notesPage.isDone ? null : notesPage.continueCursor,
              notesDone: notesPage.isDone,
              marks: marksPage.page,
              marksCursor: marksPage.isDone ? null : marksPage.continueCursor,
              marksDone: marksPage.isDone,
              answers: answersPage.page,
              answersCursor: answersPage.isDone
                ? null
                : answersPage.continueCursor,
              answersDone: answersPage.isDone,
              headers,
              append,
            });
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed(
                Message.LoadFailed({ message: error.message, append }),
              ),
            ),
          ),
    ),
  );
}

class SearchNotes extends Command.Service<SearchNotes>()("Notes.search", {
  args: { query: Schema.String },
  success: Schema.Union([Message.cases.SearchDone, Message.cases.SearchFailed]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ query }) =>
          Effect.sleep("180 millis").pipe(
            Effect.andThen(
              api.query("notesSearch:find", { query }, Schema.Array(SearchHit)),
            ),
            Effect.match({
              onSuccess: (hits) => Message.SearchDone({ query, hits }),
              onFailure: ({ message }) =>
                Message.SearchFailed({ query, message }),
            }),
          ),
    ),
  );
}

class LoadAnswerBody extends Command.Service<LoadAnswerBody>()(
  "Notes.answerBody",
  {
    args: { threadId: Schema.String },
    success: Schema.Union([
      Message.cases.AnswerBodyLoaded,
      Message.cases.AnswerBodyFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ threadId }) =>
          api
            .query(
              "companionThreads:getBody",
              { threadId },
              Schema.NullOr(AnswerTranscript),
            )
            .pipe(
              Effect.match({
                onSuccess: (transcript) =>
                  Message.AnswerBodyLoaded({ threadId, transcript }),
                onFailure: ({ message }) =>
                  Message.AnswerBodyFailed({ threadId, message }),
              }),
            ),
    ),
  );
}

class DeleteItem extends Command.Service<DeleteItem>()("Notes.delete", {
  args: { target: DeleteTarget },
  success: Schema.Union([Message.cases.Deleted, Message.cases.DeleteFailed]),
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ target }) =>
          Effect.gen(function* () {
            let noteId = target.id;
            if (target.kind === "note" && isQueuedNoteId(target.id)) {
              const remote = yield* resolveQueuedNote(api, target.id);
              if (remote === null) {
                yield* cancelQueuedLocal(api, "note", target.id);
                return Message.Deleted({ target });
              }
              noteId = remote;
            }
            const call =
              target.kind === "note"
                ? api.mutation("userNotes:remove", { noteId }, Schema.Null)
                : api.mutation(
                    "companionThreads:remove",
                    { threadId: target.id },
                    Schema.Null,
                  );
            const outcome = yield* call.pipe(
              Effect.match({
                onSuccess: () => ({ _tag: "Done" as const }),
                onFailure: (error) => ({ _tag: "Failed" as const, error }),
              }),
            );
            if (outcome._tag === "Done") return Message.Deleted({ target });
            if (outcome.error.reason === "offline") {
              const operations: ReadonlyArray<QueuedOperation> =
                target.kind === "note"
                  ? [
                      {
                        _tag: "NoteRemove",
                        id: `remove-note:${noteId}`,
                        noteId,
                      },
                    ]
                  : [
                      {
                        _tag: "ThreadRemove",
                        id: `remove-thread:${target.id}`,
                        threadId: target.id,
                      },
                    ];
              const queued = yield* enqueueOperations(api, operations);
              if (queued) return Message.Deleted({ target });
            }
            return Message.DeleteFailed({
              target,
              message: outcome.error.message,
            });
          }),
    ),
  );
}

class LoadArticleChoices extends Command.Service<LoadArticleChoices>()(
  "Notes.articleChoices",
  {
    success: Schema.Union([
      Message.cases.ArticlesLoaded,
      Message.cases.ArticlesFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api
          .query(
            "home:upNextPage",
            { paginationOpts: { numItems: 20, cursor: null }, kind: "all" },
            UpNextPage,
          )
          .pipe(
            Effect.match({
              onSuccess: ({ page }) =>
                Message.ArticlesLoaded({ articles: page }),
              onFailure: ({ message }) => Message.ArticlesFailed({ message }),
            }),
          ),
    ),
  );
}

class CreateNote extends Command.Service<CreateNote>()("Notes.create", {
  args: {
    articleId: Schema.String,
    selectedText: Schema.String,
    contentPlain: Schema.String,
    clientKey: Schema.String,
  },
  success: Schema.Union([
    Message.cases.NewNoteSaved,
    Message.cases.NewNoteFailed,
  ]),
  mode: "queue",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, selectedText, contentPlain, clientKey }) =>
          Effect.gen(function* () {
            const localId = queuedNoteId(clientKey);
            const content = noteHtml(contentPlain);
            const outcome = yield* api
              .mutation(
                "userNotes:create",
                {
                  articleId,
                  selectedText,
                  content,
                  contentPlain,
                  clientKey,
                },
                Schema.String,
              )
              .pipe(
                Effect.match({
                  onSuccess: (noteId) => ({
                    _tag: "Done" as const,
                    noteId,
                  }),
                  onFailure: (error) => ({
                    _tag: "Failed" as const,
                    error,
                  }),
                }),
              );
            if (outcome._tag === "Done") {
              yield* cancelQueuedLocal(api, "note", localId);
              yield* flushAccountWrites(api);
              return Message.NewNoteSaved({ noteId: outcome.noteId });
            }
            if (outcome.error.reason === "offline") {
              const now = Date.now();
              const localNote: typeof NotePreview.Type = {
                _id: localId,
                articleId,
                selectedText,
                contentPlain,
                createdAt: now,
                updatedAt: now,
              };
              const queued = yield* enqueueOperations(api, [
                {
                  _tag: "NoteCreate",
                  id: `note:${clientKey}`,
                  scope: { articleId, unitIndex: null },
                  localId,
                  input: {
                    articleId,
                    selectedText,
                    content,
                    contentPlain,
                    clientKey,
                  },
                },
              ]);
              if (queued) {
                return Message.NewNoteSaved({
                  noteId: localId,
                  queued: true,
                  localNote,
                });
              }
            }
            return Message.NewNoteFailed({
              message: outcome.error.message,
            });
          }),
    ),
  );
}

function mergeById<A extends { readonly _id: string }>(
  existing: ReadonlyArray<A>,
  incoming: ReadonlyArray<A>,
): Array<A> {
  const seen = new Set(existing.map((item) => item._id));
  const out = [...existing];
  for (const item of incoming) {
    if (!seen.has(item._id)) {
      seen.add(item._id);
      out.push(item);
    }
  }
  return out;
}

function mergeHeaders(
  existing: ReadonlyArray<typeof ArticleHeader.Type>,
  incoming: ReadonlyArray<typeof ArticleHeader.Type>,
): Array<typeof ArticleHeader.Type> {
  const byId = new Map<string, typeof ArticleHeader.Type>();
  for (const header of existing) byId.set(header.articleId, header);
  for (const header of incoming) byId.set(header.articleId, header);
  return [...byId.values()];
}

type GroupItem =
  | {
      readonly kind: "note";
      readonly id: string;
      readonly rank: number;
      readonly made: number;
      readonly note: typeof NotePreview.Type;
    }
  | {
      readonly kind: "mark";
      readonly id: string;
      readonly rank: number;
      readonly made: number;
      readonly mark: typeof HighlightRow.Type;
    }
  | {
      readonly kind: "answer";
      readonly id: string;
      readonly rank: number;
      readonly made: number;
      readonly answer: typeof AnswerPreview.Type;
    };

interface ArticleGroup {
  readonly articleId: string;
  latest: number;
  readonly items: Array<GroupItem>;
}

function buildGroups(
  notes: ReadonlyArray<typeof NotePreview.Type>,
  marks: ReadonlyArray<typeof HighlightRow.Type>,
  answers: ReadonlyArray<typeof AnswerPreview.Type>,
): Array<ArticleGroup> {
  const groups = new Map<string, ArticleGroup>();
  const put = (articleId: string, activity: number, item: GroupItem) => {
    const existing = groups.get(articleId);
    if (existing) {
      if (activity > existing.latest) existing.latest = activity;
      existing.items.push(item);
    } else {
      groups.set(articleId, { articleId, latest: activity, items: [item] });
    }
  };
  for (const note of notes) {
    put(note.articleId, note.updatedAt, {
      kind: "note",
      id: note._id,
      rank: 0,
      made: note.createdAt,
      note,
    });
  }
  for (const mark of marks) {
    put(mark.articleId, mark.createdAt, {
      kind: "mark",
      id: mark._id,
      rank: 1,
      made: mark.createdAt,
      mark,
    });
  }
  for (const answer of answers) {
    const kept = answer.keptAt ?? answer.updatedAt;
    put(answer.articleId, kept, {
      kind: "answer",
      id: answer._id,
      rank: 2,
      made: kept,
      answer,
    });
  }
  const ordered = [...groups.values()];
  for (const group of ordered) {
    group.items.sort(
      (a, b) => a.rank - b.rank || a.made - b.made || compareIds(a.id, b.id),
    );
  }
  ordered.sort(
    (a, b) => b.latest - a.latest || compareIds(a.articleId, b.articleId),
  );
  return ordered;
}

function compareIds(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function itemSearchText(item: GroupItem): string {
  if (item.kind === "note") {
    return `${item.note.contentPlain}\n${item.note.selectedText}`;
  }
  if (item.kind === "mark") return item.mark.text;
  return [
    item.answer.question ?? "",
    item.answer.selection,
    item.answer.preview,
  ].join("\n");
}

function filterGroups(
  groups: ReadonlyArray<ArticleGroup>,
  headers: ReadonlyMap<string, typeof ArticleHeader.Type>,
  query: string,
): Array<ArticleGroup> {
  const words = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word.length > 0);
  if (words.length === 0) return [...groups];
  const matched: Array<ArticleGroup> = [];
  for (const group of groups) {
    const title = headers.get(group.articleId)?.article?.title ?? "";
    const items = group.items.filter((item) => {
      const text = `${title}\n${itemSearchText(item)}`.toLowerCase();
      return words.every((word) => text.includes(word));
    });
    if (items.length > 0) {
      matched.push({
        articleId: group.articleId,
        latest: group.latest,
        items,
      });
    }
  }
  return matched;
}

const NotesListView = Native.component({
  name: "NotesListView",
  props: Schema.Struct({
    canGoBack: Schema.Boolean,
    active: Schema.Boolean,
  }),
  model: Schema.Struct({
    loading: Schema.Boolean,
    reloading: Schema.Boolean,
    loadingMore: Schema.Boolean,
    loaded: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    moreProblem: Schema.NullOr(Schema.String),
    notes: Schema.Array(NotePreview),
    notesCursor: Schema.NullOr(Schema.String),
    notesDone: Schema.Boolean,
    marks: Schema.Array(HighlightRow),
    marksCursor: Schema.NullOr(Schema.String),
    marksDone: Schema.Boolean,
    answers: Schema.Array(AnswerPreview),
    answersCursor: Schema.NullOr(Schema.String),
    answersDone: Schema.Boolean,
    headers: Schema.Array(ArticleHeader),
    query: Schema.String,
    searching: Schema.Boolean,
    searchedQuery: Schema.String,
    searchHits: Schema.Array(SearchHit),
    searchProblem: Schema.NullOr(Schema.String),
    expandedAnswerId: Schema.NullOr(Schema.String),
    loadingAnswerId: Schema.NullOr(Schema.String),
    answerTranscript: Schema.NullOr(AnswerTranscript),
    answerProblem: Schema.NullOr(Schema.String),
    deletingId: Schema.NullOr(Schema.String),
    deleteProblem: Schema.NullOr(Schema.String),
    failedDelete: Schema.NullOr(DeleteTarget),
    composing: Schema.Boolean,
    loadingArticles: Schema.Boolean,
    articleChoices: Schema.Array(ArticleOption),
    articlesProblem: Schema.NullOr(Schema.String),
    selectedArticleId: Schema.NullOr(Schema.String),
    composeQuote: Schema.String,
    composeDraft: Schema.String,
    composeKey: Schema.String,
    savingNew: Schema.Boolean,
    composeProblem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: NotesListEvents,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loading: true,
      reloading: false,
      loadingMore: false,
      loaded: false,
      problem: null,
      moreProblem: null,
      notes: [],
      notesCursor: null,
      notesDone: false,
      marks: [],
      marksCursor: null,
      marksDone: false,
      answers: [],
      answersCursor: null,
      answersDone: false,
      headers: [],
      query: "",
      searching: false,
      searchedQuery: "",
      searchHits: [],
      searchProblem: null,
      expandedAnswerId: null,
      loadingAnswerId: null,
      answerTranscript: null,
      answerProblem: null,
      deletingId: null,
      deleteProblem: null,
      failedDelete: null,
      composing: false,
      loadingArticles: false,
      articleChoices: [],
      articlesProblem: null,
      selectedArticleId: null,
      composeQuote: "",
      composeDraft: "",
      composeKey: "",
      savingNew: false,
      composeProblem: null,
    }).run(
      LoadNotes.make({
        notesCursor: null,
        notesDone: false,
        marksCursor: null,
        marksDone: false,
        answersCursor: null,
        answersDone: false,
        knownArticleIds: [],
        append: false,
      }),
    ),
  onPropsChange: (props, previous) =>
    props.active && !previous.active ? Message.Returned() : undefined,
  update: {
    Returned: ($) => {
      if ($.model.loading || $.model.reloading) return $;
      const query = $.model.query.trim();
      const next = $.evolve({
        reloading: true,
        loadingMore: false,
        searching: query.length >= 2,
      }).run(
        LoadNotes.make({
          notesCursor: null,
          notesDone: false,
          marksCursor: null,
          marksDone: false,
          answersCursor: null,
          answersDone: false,
          knownArticleIds: [],
          append: false,
        }),
      );
      return query.length >= 2 ? next.run(SearchNotes.make({ query })) : next;
    },
    Load: ($) => {
      if ($.model.loading || $.model.reloading) return $;
      return $.evolve({
        loading: true,
        problem: null,
        moreProblem: null,
      }).run(
        LoadNotes.make({
          notesCursor: null,
          notesDone: false,
          marksCursor: null,
          marksDone: false,
          answersCursor: null,
          answersDone: false,
          knownArticleIds: $.model.headers.map((header) => header.articleId),
          append: false,
        }),
      );
    },
    Loaded: ($, payload) =>
      $.evolve({
        loading: false,
        reloading: false,
        loadingMore: false,
        loaded: true,
        problem: null,
        moreProblem: null,
        notes: payload.append
          ? mergeById($.model.notes, payload.notes)
          : [...payload.notes],
        notesCursor: payload.notesCursor,
        notesDone: payload.notesDone,
        marks: payload.append
          ? mergeById($.model.marks, payload.marks)
          : [...payload.marks],
        marksCursor: payload.marksCursor,
        marksDone: payload.marksDone,
        answers: payload.append
          ? mergeById($.model.answers, payload.answers)
          : [...payload.answers],
        answersCursor: payload.answersCursor,
        answersDone: payload.answersDone,
        headers: mergeHeaders($.model.headers, payload.headers),
      }),
    LoadFailed: ($, { message, append }) =>
      append
        ? $.evolve({ loadingMore: false, moreProblem: message })
        : $.evolve({ loading: false, reloading: false, problem: message }),
    LoadMore: ($) => {
      const hasMore = !(
        $.model.notesDone &&
        $.model.marksDone &&
        $.model.answersDone
      );
      if (
        !hasMore ||
        $.model.loading ||
        $.model.reloading ||
        $.model.loadingMore
      ) {
        return $;
      }
      return $.evolve({
        loadingMore: true,
        moreProblem: null,
      }).run(
        LoadNotes.make({
          notesCursor: $.model.notesCursor,
          notesDone: $.model.notesDone,
          marksCursor: $.model.marksCursor,
          marksDone: $.model.marksDone,
          answersCursor: $.model.answersCursor,
          answersDone: $.model.answersDone,
          knownArticleIds: $.model.headers.map((header) => header.articleId),
          append: true,
        }),
      );
    },
    ChangeQuery: ($, { value }) => {
      const trimmed = value.trim();
      if (trimmed.length < 2) {
        return $.evolve({
          query: value,
          searching: false,
          searchedQuery: trimmed,
          searchHits: [],
          searchProblem: null,
        });
      }
      return $.evolve({
        query: value,
        searching: true,
        searchProblem: null,
      }).run(SearchNotes.make({ query: trimmed }));
    },
    ClearQuery: ($) =>
      $.evolve({
        query: "",
        searching: false,
        searchedQuery: "",
        searchHits: [],
        searchProblem: null,
      }),
    SearchDone: ($, { query, hits }) =>
      $.model.query.trim() === query
        ? $.evolve({
            searching: false,
            searchedQuery: query,
            searchHits: hits,
            searchProblem: null,
          })
        : $,
    SearchFailed: ($, { query, message }) =>
      $.model.query.trim() === query
        ? $.evolve({
            searching: false,
            searchedQuery: "",
            searchHits: [],
            searchProblem: message,
          })
        : $,
    RetrySearch: ($) => {
      const trimmed = $.model.query.trim();
      if (trimmed.length < 2 || $.model.searching) return $;
      return $.evolve({
        searching: true,
        searchProblem: null,
      }).run(SearchNotes.make({ query: trimmed }));
    },
    ToggleAnswer: ($, { threadId }) => {
      if ($.model.expandedAnswerId === threadId) {
        return $.evolve({
          expandedAnswerId: null,
          loadingAnswerId: null,
          answerTranscript: null,
          answerProblem: null,
        });
      }
      return $.evolve({
        expandedAnswerId: threadId,
        loadingAnswerId: threadId,
        answerTranscript: null,
        answerProblem: null,
      }).run(LoadAnswerBody.make({ threadId }));
    },
    RetryAnswerBody: ($, { threadId }) =>
      $.model.loadingAnswerId === threadId
        ? $
        : $.evolve({
            expandedAnswerId: threadId,
            loadingAnswerId: threadId,
            answerTranscript: null,
            answerProblem: null,
          }).run(LoadAnswerBody.make({ threadId })),
    AnswerBodyLoaded: ($, { threadId, transcript }) =>
      $.model.expandedAnswerId === threadId
        ? $.evolve({
            loadingAnswerId: null,
            answerTranscript: transcript,
            answerProblem:
              transcript === null
                ? "This answer is no longer available."
                : null,
          })
        : $,
    AnswerBodyFailed: ($, { threadId, message }) =>
      $.model.expandedAnswerId === threadId
        ? $.evolve({
            loadingAnswerId: null,
            answerProblem: message,
          })
        : $,
    AskDelete: ($, { target }) => {
      if ($.model.deletingId !== null) return $;
      return $.run(
        Alert.Alert.make({
          title:
            target.kind === "answer"
              ? "Delete this answer?"
              : "Delete this note?",
          message: "This deletes it from your account.",
          buttons: [
            { id: "cancel", text: "Cancel", style: "cancel" },
            { id: "delete", text: "Delete", style: "destructive" },
          ],
        }).pipe(
          Command.map((pressed) =>
            Message.DeleteDecision({
              target,
              confirmed: Result.getOrUndefined(pressed) === "delete",
            }),
          ),
        ),
      );
    },
    DeleteDecision: ($, { target, confirmed }) => {
      if (!confirmed || $.model.deletingId !== null) return $;
      return $.evolve({
        deletingId: target.id,
        deleteProblem: null,
        failedDelete: null,
      }).run(DeleteItem.make({ target }));
    },
    Deleted: ($, { target }) =>
      $.evolve({
        deletingId: null,
        deleteProblem: null,
        failedDelete: null,
        notes:
          target.kind === "note"
            ? $.model.notes.filter((note) => note._id !== target.id)
            : $.model.notes,
        answers:
          target.kind === "answer"
            ? $.model.answers.filter((answer) => answer._id !== target.id)
            : $.model.answers,
        searchHits: $.model.searchHits.filter((hit) => hit.id !== target.id),
        expandedAnswerId:
          $.model.expandedAnswerId === target.id
            ? null
            : $.model.expandedAnswerId,
      }),
    DeleteFailed: ($, { target, message }) =>
      $.evolve({
        deletingId: null,
        deleteProblem: message,
        failedDelete: target,
      }),
    StartCompose: ($) => {
      const fromHeaders = $.model.headers.flatMap((header) =>
        header.article !== null
          ? [{ _id: header.articleId, title: header.article.title }]
          : [],
      );
      const merged = mergeById($.model.articleChoices, fromHeaders);
      const picked = $.model.selectedArticleId ?? merged[0]?._id ?? null;
      return $.evolve({
        composing: true,
        loadingArticles: true,
        articlesProblem: null,
        composeProblem: null,
        articleChoices: merged,
        selectedArticleId: picked,
      }).run(LoadArticleChoices.make({}));
    },
    CancelCompose: ($) =>
      $.model.savingNew
        ? $
        : $.evolve({
            composing: false,
            composeProblem: null,
            articlesProblem: null,
          }),
    ArticlesLoaded: ($, { articles }) => {
      const merged = mergeById($.model.articleChoices, articles);
      return $.evolve({
        loadingArticles: false,
        articlesProblem: null,
        articleChoices: merged,
        selectedArticleId: $.model.selectedArticleId ?? merged[0]?._id ?? null,
      });
    },
    ArticlesFailed: ($, { message }) =>
      $.evolve({
        loadingArticles: false,
        articlesProblem: message,
      }),
    PickArticle: ($, { articleId }) =>
      $.evolve({ selectedArticleId: articleId, composeProblem: null }),
    ChangeQuote: ($, { value }) =>
      $.evolve({ composeQuote: value, composeKey: "", composeProblem: null }),
    ChangeDraft: ($, { value }) =>
      $.evolve({ composeDraft: value, composeKey: "", composeProblem: null }),
    SaveNewNote: ($) => {
      if ($.model.savingNew) return $;
      const articleId = $.model.selectedArticleId;
      const trimmed = $.model.composeDraft.trim();
      if (articleId === null || trimmed.length === 0) return $;
      const clientKey = $.model.composeKey === "" ? uuid() : $.model.composeKey;
      return $.evolve({
        savingNew: true,
        composeKey: clientKey,
        composeProblem: null,
      }).run(
        CreateNote.make({
          articleId,
          selectedText: $.model.composeQuote.trim(),
          contentPlain: trimmed,
          clientKey,
        }),
      );
    },
    NewNoteSaved: ($, { queued, localNote }) => {
      if (queued === true) {
        return $.evolve({
          savingNew: false,
          composeProblem: null,
          notes:
            localNote === undefined
              ? $.model.notes
              : mergeById($.model.notes, [localNote]),
        });
      }
      return $.evolve({
        savingNew: false,
        composing: false,
        composeQuote: "",
        composeDraft: "",
        composeKey: "",
        composeProblem: null,
        reloading: true,
      }).run(
        LoadNotes.make({
          notesCursor: null,
          notesDone: false,
          marksCursor: null,
          marksDone: false,
          answersCursor: null,
          answersDone: false,
          knownArticleIds: $.model.headers.map((header) => header.articleId),
          append: false,
        }),
      );
    },
    NewNoteFailed: ($, { message }) =>
      $.evolve({
        savingNew: false,
        composeProblem: message,
      }),
    OpenNote: ($, { noteId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Note({ params: { noteId } })).pipe(
          Command.asNoop,
        ),
      ),
    OpenArticle: ($, { articleId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
          Command.asNoop,
        ),
      ),
    ShowMap: ($) => $.emit(NotesListEvents.ShowMap()),
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
  },
  view: (h, model) => {
    const headerMap = new Map(
      model.headers.map((header) => [header.articleId, header]),
    );
    const allGroups = buildGroups(model.notes, model.marks, model.answers);
    const visibleGroups = filterGroups(allGroups, headerMap, model.query);
    const shownIds = new Set(
      visibleGroups.flatMap((group) => group.items.map((item) => item.id)),
    );
    const trimmedQuery = model.query.trim();
    const extraHits =
      trimmedQuery.length >= 2 && model.searchedQuery === trimmedQuery
        ? model.searchHits.filter((hit) => !shownIds.has(hit.id))
        : [];
    const hasMore = !(model.notesDone && model.marksDone && model.answersDone);
    const emptyList =
      model.loaded &&
      !model.loading &&
      model.problem === null &&
      visibleGroups.length === 0 &&
      extraHits.length === 0;

    const tappable = (options: {
      readonly id: string;
      readonly label: string;
      readonly onPress: typeof Message.Type;
      readonly onLongPress?: typeof Message.Type;
      readonly hint?: string;
    }) => {
      const held = options.onLongPress;
      return Pressable(h, {
        props: { pressedStyle: { opacity: 0.55 } },
        onPress: options.onPress,
        ...(held === undefined ? {} : { onLongPress: () => held }),
      })
        .key(options.id)
        .prop("testID", options.id)
        .prop("accessible", true)
        .prop("role", "button")
        .prop("accessibilityLabel", options.label)
        .prop("accessibilityHint", options.hint ?? "");
    };

    const groupTitle = (group: ArticleGroup) => {
      const header = headerMap.get(group.articleId);
      const article = header?.article ?? null;
      const host = article ? hostOf(article.url) : null;
      const groupName = () => {
        if (article !== null) return article.title;
        return header === undefined
          ? "Loading article"
          : "Article no longer in your library";
      };
      const name = groupName();
      const words = [
        title(h, name, {
          ...type.title2,
          fontSize: 20,
          color: article === null ? theme.muted : theme.ink,
        }),
        text(
          h,
          [host, groupDay(group.latest)]
            .filter((part): part is string => part !== null)
            .join(" · "),
          type.caption,
          theme.muted,
        ),
      ];
      return article === null
        ? h.view
            .style({ gap: 3, paddingTop: 24, paddingBottom: 11 })
            .children(...words)
        : tappable({
            id: `title-${group.articleId}`,
            label: name,
            onPress: Message.OpenArticle({ articleId: group.articleId }),
          })
            .style({ gap: 3, paddingTop: 24, paddingBottom: 11 })
            .children(...words);
    };

    const entry = (item: GroupItem, readable: boolean) => {
      if (item.kind === "note") {
        const note = item.note;
        return h.view
          .key(`note-${note._id}`)
          .style({ paddingVertical: 11, gap: 6 })
          .children(
            tappable({
              id: `open-note-${note._id}`,
              label: `Your note: ${note.contentPlain}`,
              hint: "Opens your note. Hold to delete it.",
              onPress: Message.OpenNote({ noteId: note._id }),
              onLongPress: Message.AskDelete({
                target: { kind: "note", id: note._id },
              }),
            })
              .style({ gap: 6 })
              .children(
                note.selectedText.length > 0 &&
                  quoteText(h, note.selectedText, 2),
                penned(h, note.contentPlain),
              ),
            note.contentPlain.length > 360 &&
              note.contentPlain.endsWith("…") &&
              textButton(h, {
                label: "Read the whole note",
                onPress: Message.OpenNote({ noteId: note._id }),
              }),
            text(
              h,
              stamp(note.createdAt),
              { fontSize: 11, paddingLeft: 12 },
              theme.muted,
            ),
          );
      }

      if (item.kind === "mark") {
        const mark = item.mark;
        const underline = mark.kind === "underline";
        const kind = underline ? "Underline" : "Highlight";
        const words = [
          h.text
            .style({
              color: theme.ink,
              fontFamily: serif,
              fontSize: 17,
              lineHeight: 22,
            })
            .children(
              h.text
                .style(
                  underline
                    ? {
                        textDecorationLine: "underline",
                        textDecorationColor: markColor(mark.color, true),
                      }
                    : { backgroundColor: markColor(mark.color, false) },
                )
                .children(mark.text),
            ),
          text(
            h,
            `${kind} · ${stamp(mark.createdAt)}`,
            { fontSize: 11 },
            theme.muted,
          ),
        ];
        return readable
          ? tappable({
              id: `mark-${mark._id}`,
              label: `${kind}: ${mark.text}`,
              onPress: Message.OpenArticle({ articleId: mark.articleId }),
            })
              .style({ paddingVertical: 11, gap: 4 })
              .children(...words)
          : h.view
              .key(`mark-${mark._id}`)
              .style({ paddingVertical: 11, gap: 4 })
              .children(...words);
      }

      const answer = item.answer;
      const expanded = model.expandedAnswerId === answer._id;
      const annotated =
        answer.annotation !== undefined && answer.annotation !== null;
      const heading = `${annotated ? "Lyrid’s note" : "Lyrid’s answer"} · ${answerLabel(answer.mode, answer.annotation)}`;
      const subject = firstText(answer.question, answer.selection);
      const transcript =
        model.answerTranscript?._id === answer._id
          ? model.answerTranscript
          : null;
      return h.view
        .key(`answer-${answer._id}`)
        .style({ paddingVertical: 11, gap: 10 })
        .children(
          tappable({
            id: `unfold-${answer._id}`,
            label: heading,
            hint: expanded ? "Expanded" : "Collapsed",
            onPress: Message.ToggleAnswer({ threadId: answer._id }),
            onLongPress: Message.AskDelete({
              target: { kind: "answer", id: answer._id },
            }),
          })
            .style({
              minHeight: 44,
              flexDirection: "row",
              alignItems: "flex-start",
              gap: 6,
              paddingTop: 4,
            })
            .children(
              symbol(h, expanded ? "chevron.down" : "chevron.right", {
                size: 11,
                color: theme.muted,
              }),
              h.view
                .style({ flex: 1, gap: 2 })
                .children(
                  text(h, heading, type.footnote, theme.muted),
                  !expanded &&
                    subject !== "" &&
                    text(h, subject, type.caption, theme.muted).prop(
                      "numberOfLines",
                      1,
                    ),
                ),
            ),
          expanded &&
            h.view.style({ gap: 12 }).children(
              readable
                ? tappable({
                    id: `passage-${answer._id}`,
                    label: answer.selection || "Open the article",
                    onPress: Message.OpenArticle({
                      articleId: answer.articleId,
                    }),
                  }).children(
                    quoteText(h, answer.selection || "Open the article", 2),
                  )
                : answer.selection !== "" && quoteText(h, answer.selection, 2),
              model.loadingAnswerId === answer._id &&
                loading(h, "Loading answer"),
              model.answerProblem !== null &&
                problem(h, model.answerProblem, {
                  onPress: Message.RetryAnswerBody({ threadId: answer._id }),
                }),
              transcript !== null &&
                h.view.style({ gap: 12 }).children(
                  transcript.legacyOversized === true &&
                    text(
                      h,
                      "This older conversation is larger than the current save limit. The complete saved conversation is shown.",
                      type.caption,
                      theme.muted,
                    ),
                  typeof transcript.question === "string" &&
                    transcript.question !== "" &&
                    text(h, transcript.question, {
                      fontSize: 16,
                      fontWeight: "500",
                    }),
                  ...transcript.turns.map((turn, index) =>
                    text(
                      h,
                      turn.content,
                      turn.role === "user"
                        ? { fontSize: 16, fontWeight: "500" }
                        : { fontFamily: serif, fontSize: 16, lineHeight: 22 },
                      turn.role === "user" ? theme.ink : theme.muted,
                    )
                      .prop("selectable", true)
                      .key(`turn-${index}`),
                  ),
                ),
            ),
        );
    };

    const compose = () =>
      model.composing &&
      editorSheet(h, {
        title: "New note",
        closeTitle: "Cancel",
        onClose: Message.CancelCompose(),
        dismissible: !model.savingNew && model.composeDraft.trim() === "",
        save: {
          disabled:
            model.savingNew ||
            model.selectedArticleId === null ||
            model.composeDraft.trim().length === 0,
          onPress: Message.SaveNewNote(),
        },
        children: [
          model.loadingArticles &&
            model.articleChoices.length === 0 &&
            loading(h, "Loading articles"),
          model.articlesProblem !== null &&
            problem(h, model.articlesProblem, {
              onPress: Message.StartCompose(),
            }),
          model.articleChoices.length === 0 &&
            !model.loadingArticles &&
            text(
              h,
              "Add an article to your library before creating a note.",
              type.subheadline,
              theme.muted,
            ),
          model.articleChoices.length > 0 &&
            formSection(h, {
              id: "article-choices",
              header: "Article",
              rows: model.articleChoices.slice(0, 8).map((article) => {
                const chosen = model.selectedArticleId === article._id;
                return tappable({
                  id: `pick-${article._id}`,
                  label: article.title,
                  onPress: Message.PickArticle({ articleId: article._id }),
                })
                  .prop("accessibilityState", { selected: chosen })
                  .style({
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 8,
                  })
                  .children(
                    text(h, article.title, { ...type.body, flex: 1 }),
                    h.view
                      .style({
                        width: 15,
                        alignItems: "center",
                        justifyContent: "center",
                      })
                      .children(chosen && symbol(h, "checkmark", { size: 15 })),
                  );
              }),
            }),
          h.input
            .value(model.composeQuote)
            .prop("placeholder", "Passage or quote (optional)")
            .prop("placeholderTextColor", theme.muted)
            .prop("editable", !model.savingNew)
            .prop("accessibilityLabel", "Passage or quote")
            .on("input", ({ value }) => Message.ChangeQuote({ value }))
            .style({
              minHeight: 44,
              fontFamily: serif,
              fontStyle: "italic",
              fontSize: 15,
              color: theme.soft,
            }),
          h.input
            .value(model.composeDraft)
            .prop("placeholder", "Write your note")
            .prop("placeholderTextColor", theme.muted)
            .prop("multiline", true)
            .prop("editable", !model.savingNew)
            .prop("accessibilityLabel", "New note text")
            .on("input", ({ value }) => Message.ChangeDraft({ value }))
            .style({
              minHeight: 160,
              fontSize: 17,
              color: theme.ink,
              textAlignVertical: "top",
            }),
          model.savingNew && loading(h, "Saving…"),
          model.composeProblem !== null &&
            problem(h, model.composeProblem, {
              onPress: Message.SaveNewNote(),
              disabled: model.savingNew,
            }),
        ],
      });

    const failedDelete = model.failedDelete;

    return edgeScreen(h).children(
      topBar(h, {
        ...(h.props.canGoBack ? { back: Message.Back() } : {}),
        trailing: [
          {
            id: "map",
            symbol: "point.3.connected.trianglepath.dotted",
            label: "Map of ideas",
          },
        ],
        onPress: () => Message.ShowMap(),
      }),
      screenScroll(h)
        .prop("contentContainerStyle", {
          paddingHorizontal: 16,
          paddingBottom: tabBarClearance,
        })
        .children(
          RefreshControl(h)
            .refreshing(model.loading && model.loaded)
            .on("refresh", Message.Load()),
          title(h, "Notes", { ...type.largeTitle, paddingBottom: 6 }),
          h.view.style({ flexDirection: "row" }).children(
            capsuleSearch(h, {
              id: "notes-search",
              value: model.query,
              placeholder: "Search your notes",
              onInput: (value) => Message.ChangeQuery({ value }),
              onClear: Message.ClearQuery(),
            }),
          ),
          model.loaded &&
            model.problem !== null &&
            problem(h, model.problem, { onPress: Message.Load() }),
          model.deleteProblem !== null &&
            problem(
              h,
              model.deleteProblem,
              failedDelete === null
                ? undefined
                : {
                    onPress: Message.DeleteDecision({
                      target: failedDelete,
                      confirmed: true,
                    }),
                  },
            ),
          !model.loaded && model.loading && loading(h, "Loading notes"),
          !model.loaded &&
            model.problem !== null &&
            emptyState(h, {
              symbol: "wifi.slash",
              title: "Your notes didn’t load",
              detail: model.problem,
              action: { label: "Try again", onPress: Message.Load() },
            }),
          emptyList &&
            trimmedQuery.length === 0 &&
            !hasMore &&
            emptyState(h, {
              symbol: "pencil.line",
              title: "No notes yet",
              detail: "Highlight text while reading to create notes.",
            }),
          emptyList &&
            trimmedQuery.length > 0 &&
            !model.searching &&
            model.searchProblem === null &&
            !hasMore &&
            emptyState(h, {
              symbol: "magnifyingglass",
              title: `No results for “${trimmedQuery}”`,
              detail: "Check the spelling, or try other words.",
            }),
          ...visibleGroups.map((group) => {
            const readable =
              (headerMap.get(group.articleId)?.article ?? null) !== null;
            return h.view
              .key(`group-${group.articleId}`)
              .children(
                groupTitle(group),
                ...group.items.map((item) => entry(item, readable)),
              );
          }),
          extraHits.length > 0 &&
            h.view.style({ paddingTop: 16 }).children(
              title(h, "Also in your notes", { ...type.title2, fontSize: 20 }),
              ...extraHits.map((hit) =>
                tappable({
                  id: `hit-${hit.id}`,
                  label: `${hit.text}, ${hit.articleTitle}`,
                  onPress:
                    hit.kind === "note"
                      ? Message.OpenNote({ noteId: hit.id })
                      : Message.OpenArticle({ articleId: hit.articleId }),
                })
                  .style({ paddingVertical: 11, gap: 4 })
                  .children(
                    text(
                      h,
                      hit.text,
                      hit.kind === "note"
                        ? type.body
                        : { ...type.body, fontFamily: serif },
                    ).prop("numberOfLines", 3),
                    text(
                      h,
                      `${hit.kind === "note" ? "Note" : "Highlight"} · ${hit.articleTitle}`,
                      type.caption,
                      theme.muted,
                    ).prop("numberOfLines", 1),
                  ),
              ),
            ),
          model.searchProblem !== null &&
            problem(
              h,
              "Couldn’t search your older notes. Check your connection.",
              { onPress: Message.RetrySearch() },
            ),
          model.moreProblem !== null &&
            problem(h, model.moreProblem, {
              onPress: Message.LoadMore(),
              disabled: model.loadingMore,
            }),
          emptyList &&
            trimmedQuery.length > 0 &&
            hasMore &&
            !model.searching &&
            text(
              h,
              "No matches in the notes loaded so far.",
              type.subheadline,
              theme.muted,
            ),
          model.loaded &&
            hasMore &&
            h.view.style({ alignItems: "center" }).children(
              model.loadingMore
                ? loading(h, "Loading more notes")
                : h.view.children(
                    Pressable(h, {
                      props: {
                        disabled: model.loading,
                        pressedStyle: { opacity: 0.55 },
                      },
                      onPress: Message.LoadMore(),
                    })
                      .prop("accessible", true)
                      .prop("role", "button")
                      .prop("accessibilityLabel", "Show more")
                      .style({ minHeight: 44, justifyContent: "center" })
                      .children(text(h, "Show more")),
                  ),
            ),
          model.loaded &&
            deskButton(h, {
              label: "New note",
              symbol: "square.and.pencil",
              disabled: model.savingNew,
              onPress: Message.StartCompose(),
            }),
        ),
      compose(),
    );
  },
});

export const NotesList = Component.provide(
  NotesListView,
  Layer.mergeAll(
    LoadNotes.layer,
    SearchNotes.layer,
    LoadAnswerBody.layer,
    DeleteItem.layer,
    LoadArticleChoices.layer,
    CreateNote.layer,
  ),
);
