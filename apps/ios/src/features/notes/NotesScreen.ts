import { Native } from "@effect/ui-native";
import { Alert, Pressable } from "@effect/ui-native/kit";
import { Effect, Layer, Result, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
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
  row,
  scrollBody,
  section,
} from "../kit";
import {
  ArticleHeader,
  answerLabel,
  fetchArticleHeaders,
  hostOf,
  plainToHtml,
  shortDate,
} from "./noteText";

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
  NewNoteSaved: { noteId: Schema.String },
  NewNoteFailed: { message: Schema.String },
  OpenNote: { noteId: Schema.String },
  OpenArticle: { articleId: Schema.String },
  OpenIdeas: {},
  Back: {},
});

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
    Effect.map(AccountApi, (api) => ({ target }) => {
      const call =
        target.kind === "note"
          ? api.mutation("userNotes:remove", { noteId: target.id }, Schema.Null)
          : api.mutation(
              "companionThreads:remove",
              { threadId: target.id },
              Schema.Null,
            );
      return call.pipe(
        Effect.match({
          onSuccess: () => Message.Deleted({ target }),
          onFailure: ({ message }) => Message.DeleteFailed({ target, message }),
        }),
      );
    }),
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
        ({ articleId, selectedText, contentPlain }) =>
          api
            .mutation(
              "userNotes:create",
              {
                articleId,
                selectedText,
                content: plainToHtml(contentPlain),
                contentPlain,
              },
              Schema.String,
            )
            .pipe(
              Effect.match({
                onSuccess: (noteId) => Message.NewNoteSaved({ noteId }),
                onFailure: ({ message }) => Message.NewNoteFailed({ message }),
              }),
            ),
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

const NotesView = Native.component({
  name: "NotesView",
  props: Schema.Struct({
    canGoBack: Schema.Boolean,
    active: Schema.Boolean,
  }),
  model: Schema.Struct({
    loading: Schema.Boolean,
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
    savingNew: Schema.Boolean,
    composeProblem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) =>
    $.set({
      loading: true,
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
      const query = $.model.query.trim();
      const next = $.evolve({
        loading: true,
        loadingMore: false,
        problem: null,
        moreProblem: null,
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
      if ($.model.loading) return $;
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
        : $.evolve({ loading: false, problem: message }),
    LoadMore: ($) => {
      const hasMore = !(
        $.model.notesDone &&
        $.model.marksDone &&
        $.model.answersDone
      );
      if (!hasMore || $.model.loading || $.model.loadingMore) return $;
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
          message: "This removes it from your account.",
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
      $.evolve({ composeQuote: value, composeProblem: null }),
    ChangeDraft: ($, { value }) =>
      $.evolve({ composeDraft: value, composeProblem: null }),
    SaveNewNote: ($) => {
      if ($.model.savingNew) return $;
      const articleId = $.model.selectedArticleId;
      const trimmed = $.model.composeDraft.trim();
      if (articleId === null || trimmed.length === 0) return $;
      return $.evolve({
        savingNew: true,
        composeProblem: null,
      }).run(
        CreateNote.make({
          articleId,
          selectedText: $.model.composeQuote.trim(),
          contentPlain: trimmed,
        }),
      );
    },
    NewNoteSaved: ($) =>
      $.evolve({
        savingNew: false,
        composing: false,
        composeQuote: "",
        composeDraft: "",
        composeProblem: null,
        loading: true,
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
      ),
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
    OpenIdeas: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Ideas()).pipe(Command.asNoop)),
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

    return page(h).children(
      scrollBody(h).children(
        h.props.canGoBack && button(h, "Back", Message.Back()),
        heading(h, "Notes"),
        h.view
          .style({ flexDirection: "row", flexWrap: "wrap", gap: 10 })
          .children(
            button(
              h,
              model.composing ? "Close new note" : "New note",
              model.composing
                ? Message.CancelCompose()
                : Message.StartCompose(),
              { primary: !model.composing, disabled: model.savingNew },
            ),
            button(h, "Idea map", Message.OpenIdeas()),
            button(h, "Refresh", Message.Load(), { disabled: model.loading }),
          ),
        model.composing &&
          h.view
            .style({
              gap: 12,
              padding: 16,
              borderWidth: 1,
              borderColor: colors.line,
              borderRadius: 10,
            })
            .children(
              section(h, "New note"),
              model.loadingArticles && caption(h, "Loading articles..."),
              model.articlesProblem !== null && alert(h, model.articlesProblem),
              model.articlesProblem !== null &&
                button(h, "Try again", Message.StartCompose()),
              model.articleChoices.length === 0 &&
                !model.loadingArticles &&
                caption(
                  h,
                  "Add an article to your library before creating a note.",
                ),
              model.articleChoices.length > 0 &&
                h.view.style({ gap: 6 }).children(
                  caption(h, "Choose an article"),
                  ...model.articleChoices.slice(0, 8).map((article) => {
                    const chosen = model.selectedArticleId === article._id;
                    return Pressable(h, {
                      props: { pressedStyle: { opacity: 0.7 } },
                      onPress: Message.PickArticle({ articleId: article._id }),
                    })
                      .key(`pick-${article._id}`)
                      .style({
                        paddingVertical: 10,
                        paddingHorizontal: 12,
                        borderWidth: 1,
                        borderColor: chosen ? colors.ink : colors.line,
                        borderRadius: 8,
                      })
                      .children(
                        h.text
                          .style({
                            color: colors.ink,
                            fontSize: 15,
                            fontWeight: chosen ? "600" : "400",
                          })
                          .children(
                            chosen
                              ? `${article.title} (Selected)`
                              : article.title,
                          ),
                      );
                  }),
                ),
              h.input
                .value(model.composeQuote)
                .placeholder("Passage or quote (optional)")
                .prop("editable", !model.savingNew)
                .prop("accessibilityLabel", "Passage or quote")
                .style(inputStyle)
                .on("input", ({ value }) => Message.ChangeQuote({ value })),
              h.input
                .value(model.composeDraft)
                .placeholder("Write your note")
                .prop("multiline", true)
                .prop("editable", !model.savingNew)
                .prop("accessibilityLabel", "New note text")
                .style({
                  ...inputStyle,
                  minHeight: 110,
                  textAlignVertical: "top",
                })
                .on("input", ({ value }) => Message.ChangeDraft({ value })),
              model.savingNew && caption(h, "Saving note..."),
              model.composeProblem !== null && alert(h, model.composeProblem),
              model.composeProblem !== null &&
                button(h, "Try again", Message.SaveNewNote(), {
                  disabled: model.savingNew,
                }),
              h.view.style({ flexDirection: "row", gap: 10 }).children(
                button(h, "Save note", Message.SaveNewNote(), {
                  primary: true,
                  disabled:
                    model.savingNew ||
                    model.selectedArticleId === null ||
                    model.composeDraft.trim().length === 0,
                }),
                button(h, "Cancel", Message.CancelCompose(), {
                  disabled: model.savingNew,
                }),
              ),
            ),
        h.view.style({ gap: 8 }).children(
          h.input
            .value(model.query)
            .placeholder("Search your notes")
            .prop("returnKeyType", "search")
            .prop("autoCapitalize", "none")
            .prop("autoCorrect", false)
            .prop("accessibilityLabel", "Search your notes")
            .style(inputStyle)
            .on("input", ({ value }) => Message.ChangeQuery({ value })),
          model.query.length > 0 &&
            button(h, "Clear search", Message.ClearQuery()),
          model.searching && caption(h, "Searching older notes..."),
        ),
        model.loading && !model.loaded && caption(h, "Loading notes..."),
        model.problem !== null && alert(h, model.problem),
        model.problem !== null && button(h, "Try again", Message.Load()),
        model.deleteProblem !== null && alert(h, model.deleteProblem),
        model.deleteProblem !== null &&
          model.failedDelete !== null &&
          button(
            h,
            "Try again",
            Message.DeleteDecision({
              target: model.failedDelete,
              confirmed: true,
            }),
            { danger: true },
          ),
        emptyList &&
          trimmedQuery.length === 0 &&
          !hasMore &&
          caption(
            h,
            "No notes yet. Write a note or highlight a passage while reading.",
          ),
        emptyList &&
          trimmedQuery.length > 0 &&
          !model.searching &&
          model.searchProblem === null &&
          caption(
            h,
            hasMore
              ? "No matches in the notes loaded so far."
              : "No matching notes.",
          ),
        ...visibleGroups.map((group) => {
          const header = headerMap.get(group.articleId);
          const article = header?.article ?? null;
          const host = article ? hostOf(article.url) : null;
          const meta = [host, shortDate(group.latest)]
            .filter((part): part is string => part !== null)
            .join(" · ");

          return h.view
            .key(`group-${group.articleId}`)
            .style({
              gap: 10,
              paddingBottom: 14,
              borderBottomWidth: 1,
              borderColor: colors.line,
            })
            .children(
              article !== null
                ? Pressable(h, {
                    props: { pressedStyle: { opacity: 0.7 } },
                    onPress: Message.OpenArticle({
                      articleId: group.articleId,
                    }),
                  })
                    .prop("role", "button")
                    .style({ gap: 4 })
                    .children(
                      caption(h, meta),
                      section(h, article.title),
                      caption(h, "Open article"),
                    )
                : h.view
                    .style({ gap: 4 })
                    .children(
                      caption(h, meta),
                      section(
                        h,
                        header === undefined
                          ? "Loading article..."
                          : "Article no longer in your library",
                      ),
                    ),
              ...group.items.map((item) => {
                if (item.kind === "note") {
                  const note = item.note;
                  return h.view
                    .key(`note-${note._id}`)
                    .style({
                      gap: 6,
                      paddingLeft: 12,
                      borderLeftWidth: 2,
                      borderColor: colors.ink,
                    })
                    .children(
                      note.selectedText.length > 0 &&
                        h.text
                          .prop("numberOfLines", 2)
                          .style({
                            color: colors.soft,
                            fontSize: 14,
                            lineHeight: 20,
                            fontStyle: "italic",
                          })
                          .children(note.selectedText),
                      Pressable(h, {
                        props: { pressedStyle: { opacity: 0.7 } },
                        onPress: Message.OpenNote({ noteId: note._id }),
                      })
                        .prop("role", "button")
                        .children(body(h, note.contentPlain)),
                      caption(h, `Note · ${shortDate(note.createdAt)}`),
                      h.view
                        .style({
                          flexDirection: "row",
                          flexWrap: "wrap",
                          gap: 10,
                        })
                        .children(
                          button(
                            h,
                            "Edit",
                            Message.OpenNote({ noteId: note._id }),
                          ),
                          button(
                            h,
                            "Delete",
                            Message.AskDelete({
                              target: { kind: "note", id: note._id },
                            }),
                            {
                              danger: true,
                              disabled: model.deletingId === note._id,
                            },
                          ),
                        ),
                    );
                }

                if (item.kind === "mark") {
                  const mark = item.mark;
                  const kindLabel =
                    mark.kind === "underline" ? "Underline" : "Highlight";
                  const markBody = h.view
                    .style({
                      gap: 4,
                      paddingLeft: 12,
                      borderLeftWidth: 2,
                      borderColor: colors.soft,
                    })
                    .children(
                      body(h, mark.text),
                      caption(h, `${kindLabel} · ${shortDate(mark.createdAt)}`),
                    );
                  return article !== null
                    ? Pressable(h, {
                        props: { pressedStyle: { opacity: 0.7 } },
                        onPress: Message.OpenArticle({
                          articleId: mark.articleId,
                        }),
                      })
                        .key(`mark-${mark._id}`)
                        .prop("role", "button")
                        .children(markBody)
                    : h.view.key(`mark-${mark._id}`).children(markBody);
                }

                const answer = item.answer;
                const expanded = model.expandedAnswerId === answer._id;
                const prefix =
                  answer.annotation !== undefined && answer.annotation !== null
                    ? "Lyrid note"
                    : "Lyrid answer";
                const label = `${prefix} · ${answerLabel(answer.mode, answer.annotation)}`;
                return h.view
                  .key(`answer-${answer._id}`)
                  .style({
                    gap: 6,
                    paddingLeft: 12,
                    borderLeftWidth: 2,
                    borderColor: colors.line,
                  })
                  .children(
                    Pressable(h, {
                      props: { pressedStyle: { opacity: 0.7 } },
                      onPress: Message.ToggleAnswer({ threadId: answer._id }),
                    })
                      .prop("role", "button")
                      .style({ gap: 4 })
                      .children(
                        caption(h, `${label} (${expanded ? "Hide" : "Show"})`),
                        answer.question !== undefined &&
                          answer.question !== null &&
                          answer.question.length > 0 &&
                          body(h, answer.question),
                        !expanded &&
                          answer.preview.length > 0 &&
                          h.text
                            .prop("numberOfLines", 2)
                            .style({
                              color: colors.soft,
                              fontSize: 15,
                              lineHeight: 21,
                            })
                            .children(answer.preview),
                      ),
                    expanded &&
                      h.view.style({ gap: 8 }).children(
                        answer.selection.length > 0 &&
                          h.text
                            .style({
                              color: colors.soft,
                              fontSize: 14,
                              lineHeight: 20,
                              fontStyle: "italic",
                            })
                            .children(answer.selection),
                        model.loadingAnswerId === answer._id &&
                          caption(h, "Loading answer..."),
                        model.answerProblem !== null &&
                          alert(h, model.answerProblem),
                        model.answerProblem !== null &&
                          button(
                            h,
                            "Try again",
                            Message.RetryAnswerBody({ threadId: answer._id }),
                          ),
                        model.answerTranscript !== null &&
                          model.answerTranscript._id === answer._id &&
                          h.view.style({ gap: 8 }).children(
                            ...model.answerTranscript.turns.map((turn, index) =>
                              turn.role === "user"
                                ? h.text
                                    .key(`turn-${answer._id}-${index}`)
                                    .style({
                                      color: colors.ink,
                                      fontSize: 15,
                                      fontWeight: "600",
                                    })
                                    .children(turn.content)
                                : h.view
                                    .key(`turn-${answer._id}-${index}`)
                                    .children(body(h, turn.content)),
                            ),
                          ),
                      ),
                    caption(h, shortDate(answer.keptAt ?? answer.updatedAt)),
                    h.view.style({ flexDirection: "row", gap: 10 }).children(
                      article !== null &&
                        button(
                          h,
                          "Open article",
                          Message.OpenArticle({
                            articleId: answer.articleId,
                          }),
                        ),
                      button(
                        h,
                        "Delete",
                        Message.AskDelete({
                          target: { kind: "answer", id: answer._id },
                        }),
                        {
                          danger: true,
                          disabled: model.deletingId === answer._id,
                        },
                      ),
                    ),
                  );
              }),
            );
        }),
        extraHits.length > 0 &&
          h.view.style({ gap: 8 }).children(
            section(h, "Also in your notes"),
            ...extraHits.map((hit) =>
              row(h, {
                id: `hit-${hit.id}`,
                title: hit.text,
                note: `${hit.kind === "note" ? "Note" : "Highlight"} · ${hit.articleTitle}`,
                onPress:
                  hit.kind === "note"
                    ? Message.OpenNote({ noteId: hit.id })
                    : Message.OpenArticle({ articleId: hit.articleId }),
              }),
            ),
          ),
        model.searchProblem !== null && alert(h, model.searchProblem),
        model.searchProblem !== null &&
          button(h, "Try again", Message.RetrySearch()),
        model.moreProblem !== null && alert(h, model.moreProblem),
        model.moreProblem !== null &&
          button(h, "Try again", Message.LoadMore(), {
            disabled: model.loadingMore,
          }),
        model.loaded &&
          hasMore &&
          button(
            h,
            model.loadingMore ? "Loading more..." : "Show more",
            Message.LoadMore(),
            { disabled: model.loading || model.loadingMore },
          ),
      ),
    );
  },
});

export const NotesScreen = Component.provide(
  NotesView,
  Layer.mergeAll(
    LoadNotes.layer,
    SearchNotes.layer,
    LoadAnswerBody.layer,
    DeleteItem.layer,
    LoadArticleChoices.layer,
    CreateNote.layer,
  ),
);
