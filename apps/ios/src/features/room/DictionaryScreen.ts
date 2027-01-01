import { Native } from "@effect/ui-native";
import { Pressable, Segmented } from "@effect/ui-native/kit";
import { Effect, Layer, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { AccountApi, AccountStatus } from "../../account/AccountApi";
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
import {
  currentRoomDate,
  extractEnglishHeadword,
  formatTimestampDate,
  plural,
  utf8ByteLength,
} from "./roomHelpers";

const LetterStatus = Schema.Struct({
  letter: Schema.String,
  hasWords: Schema.Boolean,
});

const DictionarySummary = Schema.Struct({
  total: Schema.Finite,
  complete: Schema.Boolean,
  month: Schema.Finite,
  monthCursor: Schema.NullOr(Schema.String),
  monthComplete: Schema.Boolean,
  letters: Schema.Array(LetterStatus),
});

const MonthCountResult = Schema.Struct({
  count: Schema.Finite,
  done: Schema.Boolean,
  cursor: Schema.NullOr(Schema.String),
  partial: Schema.Boolean,
});

const Headword = Schema.Struct({
  wordKey: Schema.String,
  preview: Schema.String,
  occurrences: Schema.Finite,
});

const HeadwordsResult = Schema.Struct({
  page: Schema.Array(Headword),
  done: Schema.Boolean,
  after: Schema.NullOr(Schema.String),
  partial: Schema.Boolean,
});

const LookupItem = Schema.Struct({
  _id: Schema.String,
  articleId: Schema.String,
  word: Schema.String,
  sentence: Schema.String,
  sense: Schema.String,
  articleTitle: Schema.NullOr(Schema.String),
  articleGone: Schema.Boolean,
  unitIndex: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  paragraphIndex: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  createdAt: Schema.Finite,
});

const SensesResult = Schema.Struct({
  page: Schema.Array(LookupItem),
  isDone: Schema.Boolean,
  continueCursor: Schema.String,
  partial: Schema.optionalKey(Schema.Boolean),
});

const PrepareResult = Schema.Struct({
  complete: Schema.Boolean,
  inactive: Schema.Boolean,
  processed: Schema.Finite,
});

const EnglishMeaning = Schema.Struct({
  word: Schema.String,
  entries: Schema.Array(
    Schema.Struct({
      phonetic: Schema.String,
      meanings: Schema.Array(
        Schema.Struct({
          partOfSpeech: Schema.String,
          definitions: Schema.Array(Schema.String),
        }),
      ),
      license: Schema.Struct({
        name: Schema.String,
        url: Schema.String,
      }),
      sourceUrls: Schema.Array(Schema.String),
    }),
  ),
});

const ArticleOption = Schema.Struct({
  _id: Schema.String,
  title: Schema.String,
});

const UpNextArticles = Schema.Struct({
  page: Schema.Array(ArticleOption),
});

const SavedArticlesPage = Schema.Struct({
  page: Schema.Array(
    Schema.Struct({
      article: ArticleOption,
    }),
  ),
});

const Message = UiSchema.TaggedEnum({
  Back: {},
  OpenReadingRoom: {},
  OpenArticle: { articleId: Schema.String },
  OpenAddLink: {},
  OpenSignIn: {},
  OpenServer: {},
  SelectTab: { index: Schema.Finite },
  AccountState: { status: AccountStatus },
  SummaryLoaded: {
    summary: DictionarySummary,
    monthStart: Schema.Finite,
    monthEnd: Schema.Finite,
  },
  SummaryFailed: { message: Schema.String },
  Refresh: {},
  SearchDraftChanged: { text: Schema.String },
  SubmitSearch: {},
  ClearSearch: {},
  SelectLetter: { letter: Schema.String },
  HeadwordsLoaded: { result: HeadwordsResult },
  HeadwordsFailed: { message: Schema.String },
  NextHeadwords: {},
  PrevHeadwords: {},
  ToggleHeadword: { wordKey: Schema.String },
  SensesLoaded: { wordKey: Schema.String, result: SensesResult },
  SensesFailed: { wordKey: Schema.String, message: Schema.String },
  NextSenses: {},
  PrevSenses: {},
  FallbackPageLoaded: { result: SensesResult },
  FallbackPageFailed: { message: Schema.String },
  NextFallbackPage: {},
  PrevFallbackPage: {},
  CountMoreMonth: {},
  MonthCounted: { result: MonthCountResult },
  MonthCountFailed: { message: Schema.String },
  SortMoreWords: {},
  WordsSorted: {},
  SortFailed: { message: Schema.String },
  LookupDraftChanged: { text: Schema.String },
  SubmitLookup: {},
  LookupSucceeded: { meaning: EnglishMeaning },
  LookupFailed: { message: Schema.String },
  PrefillAddWord: { word: Schema.String, sense: Schema.String },
  ArticlesLoaded: { articles: Schema.Array(ArticleOption) },
  ArticlesFailed: { message: Schema.String },
  RetryArticles: {},
  ToggleArticlePicker: {},
  SelectAddArticle: { articleId: Schema.String },
  AddWordChanged: { text: Schema.String },
  AddSenseChanged: { text: Schema.String },
  AddSentenceChanged: { text: Schema.String },
  SubmitAddWord: {},
  WordAdded: { word: Schema.String },
  AddWordFailed: { message: Schema.String },
});

class LoadSummary extends Command.Service<LoadSummary>()(
  "Dictionary.loadSummary",
  {
    args: {
      monthStart: Schema.Finite,
      monthEnd: Schema.Finite,
    },
    success: Schema.Union([
      Message.cases.AccountState,
      Message.cases.SummaryLoaded,
      Message.cases.SummaryFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ monthStart, monthEnd }) =>
          Effect.gen(function* () {
            const status = yield* api.start;
            if (status !== "signed_in") {
              return Message.AccountState({ status });
            }
            return yield* api
              .query(
                "dictionary:summary",
                { monthStart, monthEnd },
                DictionarySummary,
              )
              .pipe(
                Effect.match({
                  onSuccess: (summary) =>
                    Message.SummaryLoaded({ summary, monthStart, monthEnd }),
                  onFailure: ({ message }) =>
                    Message.SummaryFailed({ message }),
                }),
              );
          }),
    ),
  );
}

class LoadHeadwords extends Command.Service<LoadHeadwords>()(
  "Dictionary.loadHeadwords",
  {
    args: {
      query: Schema.String,
      letter: Schema.String,
      after: Schema.NullOr(Schema.String),
    },
    success: Schema.Union([
      Message.cases.HeadwordsLoaded,
      Message.cases.HeadwordsFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ query, letter, after }) =>
          api
            .query(
              "dictionary:headwords",
              {
                query,
                after,
                ...(letter.length > 0 ? { letter } : {}),
              },
              HeadwordsResult,
            )
            .pipe(
              Effect.match({
                onSuccess: (result) => Message.HeadwordsLoaded({ result }),
                onFailure: ({ message }) =>
                  Message.HeadwordsFailed({ message }),
              }),
            ),
    ),
  );
}

class LoadSenses extends Command.Service<LoadSenses>()(
  "Dictionary.loadSenses",
  {
    args: {
      wordKey: Schema.String,
      cursor: Schema.NullOr(Schema.String),
    },
    success: Schema.Union([
      Message.cases.SensesLoaded,
      Message.cases.SensesFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ wordKey, cursor }) =>
          api
            .query(
              "dictionary:senses",
              {
                wordKey,
                paginationOpts: { cursor, numItems: 4 },
              },
              SensesResult,
            )
            .pipe(
              Effect.match({
                onSuccess: (result) =>
                  Message.SensesLoaded({ wordKey, result }),
                onFailure: ({ message }) =>
                  Message.SensesFailed({ wordKey, message }),
              }),
            ),
    ),
  );
}

class LoadFallbackPage extends Command.Service<LoadFallbackPage>()(
  "Dictionary.loadFallbackPage",
  {
    args: {
      cursor: Schema.NullOr(Schema.String),
    },
    success: Schema.Union([
      Message.cases.FallbackPageLoaded,
      Message.cases.FallbackPageFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ cursor }) =>
          api
            .query(
              "dictionary:page",
              { paginationOpts: { cursor, numItems: 40 } },
              SensesResult,
            )
            .pipe(
              Effect.match({
                onSuccess: (result) => Message.FallbackPageLoaded({ result }),
                onFailure: ({ message }) =>
                  Message.FallbackPageFailed({ message }),
              }),
            ),
    ),
  );
}

class LoadMonthCount extends Command.Service<LoadMonthCount>()(
  "Dictionary.loadMonthCount",
  {
    args: {
      monthStart: Schema.Finite,
      monthEnd: Schema.Finite,
      cursor: Schema.String,
    },
    success: Schema.Union([
      Message.cases.MonthCounted,
      Message.cases.MonthCountFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ monthStart, monthEnd, cursor }) =>
          api
            .query(
              "dictionary:monthCount",
              {
                monthStart,
                monthEnd,
                paginationOpts: { cursor, numItems: 256 },
              },
              MonthCountResult,
            )
            .pipe(
              Effect.match({
                onSuccess: (result) => Message.MonthCounted({ result }),
                onFailure: ({ message }) =>
                  Message.MonthCountFailed({ message }),
              }),
            ),
    ),
  );
}

class PrepareWords extends Command.Service<PrepareWords>()(
  "Dictionary.prepareWords",
  {
    success: Schema.Union([
      Message.cases.WordsSorted,
      Message.cases.SortFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api.mutation("dictionary:preparePage", {}, PrepareResult).pipe(
          Effect.match({
            onSuccess: () => Message.WordsSorted(),
            onFailure: ({ message }) =>
              Message.SortFailed({
                message: `Could not sort your words. ${message}`,
              }),
          }),
        ),
    ),
  );
}

class LookupEnglishWord extends Command.Service<LookupEnglishWord>()(
  "Dictionary.lookupWord",
  {
    args: { word: Schema.String },
    success: Schema.Union([
      Message.cases.LookupSucceeded,
      Message.cases.LookupFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ word }) =>
          api
            .action("actions/bible:defineEnglishWord", { word }, EnglishMeaning)
            .pipe(
              Effect.match({
                onSuccess: (meaning) => Message.LookupSucceeded({ meaning }),
                onFailure: ({ message }) => Message.LookupFailed({ message }),
              }),
            ),
    ),
  );
}

class LoadArticlesForAdd extends Command.Service<LoadArticlesForAdd>()(
  "Dictionary.loadArticles",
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
        Effect.gen(function* () {
          const [upNext, saved] = yield* Effect.all(
            [
              api
                .query(
                  "home:upNextPage",
                  {
                    paginationOpts: { numItems: 20, cursor: null },
                    kind: "all",
                  },
                  UpNextArticles,
                )
                .pipe(
                  Effect.match({
                    onSuccess: ({ page }) => ({
                      ok: true,
                      items: page,
                      error: null,
                    }),
                    onFailure: ({ message }) => ({
                      ok: false,
                      items: [],
                      error: message,
                    }),
                  }),
                ),
              api
                .query(
                  "savedArticles:page",
                  { paginationOpts: { numItems: 12, cursor: null } },
                  SavedArticlesPage,
                )
                .pipe(
                  Effect.match({
                    onSuccess: ({ page }) => ({
                      ok: true,
                      items: page.map((item) => item.article),
                      error: null,
                    }),
                    onFailure: ({ message }) => ({
                      ok: false,
                      items: [],
                      error: message,
                    }),
                  }),
                ),
            ],
            { concurrency: "unbounded" },
          );
          if (!upNext.ok && !saved.ok) {
            return Message.ArticlesFailed({
              message:
                upNext.error ?? saved.error ?? "Could not load articles.",
            });
          }
          const seen = new Set<string>();
          const combined: Array<typeof ArticleOption.Type> = [];
          for (const item of [...upNext.items, ...saved.items]) {
            if (seen.has(item._id)) continue;
            seen.add(item._id);
            combined.push(item);
          }
          return Message.ArticlesLoaded({ articles: combined });
        }),
    ),
  );
}

class RecordLookupWord extends Command.Service<RecordLookupWord>()(
  "Dictionary.recordWord",
  {
    args: {
      articleId: Schema.String,
      word: Schema.String,
      sense: Schema.String,
      sentence: Schema.String,
    },
    success: Schema.Union([
      Message.cases.WordAdded,
      Message.cases.AddWordFailed,
    ]),
    mode: "queue",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId, word, sense, sentence }) =>
          api
            .mutation(
              "lookups:record",
              { articleId, word, sense, sentence },
              Schema.String,
            )
            .pipe(
              Effect.match({
                onSuccess: () => Message.WordAdded({ word }),
                onFailure: ({ message }) =>
                  Message.AddWordFailed({
                    message: `Could not save this word. ${message}`,
                  }),
              }),
            ),
    ),
  );
}

const makeSummaryCommand = () => {
  const date = currentRoomDate();
  return LoadSummary.make({
    monthStart: date.monthStart,
    monthEnd: date.monthEnd,
  });
};

const matchesQuery = (item: typeof LookupItem.Type, query: string): boolean => {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) return true;
  return (
    item.word.toLowerCase().includes(trimmed) ||
    item.sense.toLowerCase().includes(trimmed)
  );
};

const divider = <M>(h: Native.H<M>) =>
  h.view.style({ height: 1, backgroundColor: colors.line });

const TABS = ["Saved words", "Look up", "Add word"];

function noMatches(searchedAll: boolean, firstGroup: boolean): string {
  if (!searchedAll) {
    return "No matches in this group. More words remain to search.";
  }
  return firstGroup ? "No words or meanings match." : "No further matches.";
}

const DictionaryView = Native.component({
  name: "DictionaryView",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: Schema.Struct({
    status: Schema.NullOr(AccountStatus),
    tab: Schema.Finite,
    monthStart: Schema.Finite,
    monthEnd: Schema.Finite,
    loadingSummary: Schema.Boolean,
    summary: Schema.NullOr(DictionarySummary),
    summaryError: Schema.NullOr(Schema.String),
    extraMonthCount: Schema.Finite,
    monthCursor: Schema.NullOr(Schema.String),
    monthComplete: Schema.Boolean,
    countingMonth: Schema.Boolean,
    monthCountError: Schema.NullOr(Schema.String),
    sortingWords: Schema.Boolean,
    sortError: Schema.NullOr(Schema.String),
    searchDraft: Schema.String,
    appliedQuery: Schema.String,
    selectedLetter: Schema.String,
    headwordCursors: Schema.Array(Schema.String),
    loadingHeadwords: Schema.Boolean,
    headwords: Schema.NullOr(HeadwordsResult),
    headwordsError: Schema.NullOr(Schema.String),
    expandedWordKey: Schema.NullOr(Schema.String),
    senseCursors: Schema.Array(Schema.String),
    loadingSenses: Schema.Boolean,
    senses: Schema.NullOr(SensesResult),
    sensesError: Schema.NullOr(Schema.String),
    fallbackCursors: Schema.Array(Schema.String),
    loadingFallback: Schema.Boolean,
    fallbackPage: Schema.NullOr(SensesResult),
    fallbackError: Schema.NullOr(Schema.String),
    lookupDraft: Schema.String,
    lookingUp: Schema.Boolean,
    lookupResult: Schema.NullOr(EnglishMeaning),
    lookupError: Schema.NullOr(Schema.String),
    articles: Schema.Array(ArticleOption),
    loadingArticles: Schema.Boolean,
    articlesLoaded: Schema.Boolean,
    articlesError: Schema.NullOr(Schema.String),
    pickingArticle: Schema.Boolean,
    addArticleId: Schema.NullOr(Schema.String),
    addWord: Schema.String,
    addSense: Schema.String,
    addSentence: Schema.String,
    savingWord: Schema.Boolean,
    saveWordError: Schema.NullOr(Schema.String),
    savedWordNotice: Schema.NullOr(Schema.String),
  }),
  message: Message,
  restore: false,
}).make({
  init: ($) => {
    const date = currentRoomDate();
    return $.set({
      status: null,
      tab: 0,
      monthStart: date.monthStart,
      monthEnd: date.monthEnd,
      loadingSummary: true,
      summary: null,
      summaryError: null,
      extraMonthCount: 0,
      monthCursor: null,
      monthComplete: true,
      countingMonth: false,
      monthCountError: null,
      sortingWords: false,
      sortError: null,
      searchDraft: "",
      appliedQuery: "",
      selectedLetter: "",
      headwordCursors: [],
      loadingHeadwords: false,
      headwords: null,
      headwordsError: null,
      expandedWordKey: null,
      senseCursors: [],
      loadingSenses: false,
      senses: null,
      sensesError: null,
      fallbackCursors: [],
      loadingFallback: false,
      fallbackPage: null,
      fallbackError: null,
      lookupDraft: "",
      lookingUp: false,
      lookupResult: null,
      lookupError: null,
      articles: [],
      loadingArticles: false,
      articlesLoaded: false,
      articlesError: null,
      pickingArticle: false,
      addArticleId: null,
      addWord: "",
      addSense: "",
      addSentence: "",
      savingWord: false,
      saveWordError: null,
      savedWordNotice: null,
    }).run(
      LoadSummary.make({
        monthStart: date.monthStart,
        monthEnd: date.monthEnd,
      }),
    );
  },
  update: {
    Back: ($) => $.run(Router.Back.make().pipe(Command.asNoop)),
    OpenReadingRoom: ($) =>
      $.run(Router.push(AppRoute, AppRoute.ReadingRoom()).pipe(Command.asNoop)),
    OpenArticle: ($, { articleId }) =>
      $.run(
        Router.push(AppRoute, AppRoute.Article({ params: { articleId } })).pipe(
          Command.asNoop,
        ),
      ),
    OpenAddLink: ($) =>
      $.run(Router.push(AppRoute, AppRoute.AddLink()).pipe(Command.asNoop)),
    OpenSignIn: ($) =>
      $.run(Router.push(AppRoute, AppRoute.SignIn()).pipe(Command.asNoop)),
    OpenServer: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Server()).pipe(Command.asNoop)),
    SelectTab: ($, { index }) => {
      const next = index >= 0 && index < TABS.length ? index : 0;
      const needsArticles =
        next === 2 &&
        $.model.status === "signed_in" &&
        !$.model.articlesLoaded &&
        !$.model.loadingArticles;
      const updated = $.evolve({
        tab: next,
        ...(needsArticles
          ? { loadingArticles: true, articlesError: null }
          : {}),
      });
      return needsArticles ? updated.run(LoadArticlesForAdd.make({})) : updated;
    },
    AccountState: ($, { status }) =>
      $.evolve({ status, loadingSummary: false }),
    SummaryLoaded: ($, { summary, monthStart, monthEnd }) => {
      const base = $.evolve({
        status: "signed_in",
        loadingSummary: false,
        summary,
        summaryError: null,
        monthStart,
        monthEnd,
        extraMonthCount: 0,
        monthCursor: summary.monthCursor,
        monthComplete: summary.monthComplete,
        monthCountError: null,
        expandedWordKey: null,
        senseCursors: [],
        senses: null,
        sensesError: null,
      });
      if (summary.complete && summary.total === 0) {
        return base.evolve({
          loadingHeadwords: false,
          headwords: null,
          loadingFallback: false,
          fallbackPage: null,
        });
      }
      if (summary.complete) {
        const after =
          $.model.headwordCursors[$.model.headwordCursors.length - 1] ?? null;
        return base
          .evolve({ loadingHeadwords: true, headwordsError: null })
          .run(
            LoadHeadwords.make({
              query: $.model.appliedQuery,
              letter: $.model.selectedLetter,
              after,
            }),
          );
      }
      const cursor =
        $.model.fallbackCursors[$.model.fallbackCursors.length - 1] ?? null;
      return base
        .evolve({ loadingFallback: true, fallbackError: null })
        .run(LoadFallbackPage.make({ cursor }));
    },
    SummaryFailed: ($, { message }) =>
      $.evolve({ loadingSummary: false, summaryError: message }),
    Refresh: ($) =>
      $.evolve({
        loadingSummary: true,
        summaryError: null,
        headwordsError: null,
        sensesError: null,
        fallbackError: null,
        sortError: null,
        monthCountError: null,
      }).run(makeSummaryCommand()),
    SearchDraftChanged: ($, { text }) => $.evolve({ searchDraft: text }),
    SubmitSearch: ($) => {
      const query = $.model.searchDraft;
      if (utf8ByteLength(query) > 256) return $;
      if ($.model.summary === null || !$.model.summary.complete) {
        return $.evolve({ appliedQuery: query });
      }
      return $.evolve({
        appliedQuery: query,
        headwordCursors: [],
        expandedWordKey: null,
        senseCursors: [],
        senses: null,
        sensesError: null,
        loadingHeadwords: true,
        headwordsError: null,
      }).run(
        LoadHeadwords.make({
          query,
          letter: $.model.selectedLetter,
          after: null,
        }),
      );
    },
    ClearSearch: ($) => {
      if ($.model.summary === null || !$.model.summary.complete) {
        return $.evolve({ searchDraft: "", appliedQuery: "" });
      }
      return $.evolve({
        searchDraft: "",
        appliedQuery: "",
        headwordCursors: [],
        expandedWordKey: null,
        senseCursors: [],
        senses: null,
        sensesError: null,
        loadingHeadwords: true,
        headwordsError: null,
      }).run(
        LoadHeadwords.make({
          query: "",
          letter: $.model.selectedLetter,
          after: null,
        }),
      );
    },
    SelectLetter: ($, { letter }) => {
      if (letter === $.model.selectedLetter) return $;
      return $.evolve({
        selectedLetter: letter,
        headwordCursors: [],
        expandedWordKey: null,
        senseCursors: [],
        senses: null,
        sensesError: null,
        loadingHeadwords: true,
        headwordsError: null,
      }).run(
        LoadHeadwords.make({
          query: $.model.appliedQuery,
          letter,
          after: null,
        }),
      );
    },
    HeadwordsLoaded: ($, { result }) =>
      $.evolve({
        loadingHeadwords: false,
        headwords: result,
        headwordsError: null,
      }),
    HeadwordsFailed: ($, { message }) =>
      $.evolve({ loadingHeadwords: false, headwordsError: message }),
    NextHeadwords: ($) => {
      if (
        $.model.loadingHeadwords ||
        $.model.headwords === null ||
        $.model.headwords.done ||
        $.model.headwords.after === null
      ) {
        return $;
      }
      const nextCursor = $.model.headwords.after;
      return $.evolve({
        headwordCursors: [...$.model.headwordCursors, nextCursor],
        expandedWordKey: null,
        senseCursors: [],
        senses: null,
        sensesError: null,
        loadingHeadwords: true,
        headwordsError: null,
      }).run(
        LoadHeadwords.make({
          query: $.model.appliedQuery,
          letter: $.model.selectedLetter,
          after: nextCursor,
        }),
      );
    },
    PrevHeadwords: ($) => {
      if ($.model.loadingHeadwords || $.model.headwordCursors.length === 0) {
        return $;
      }
      const nextStack = $.model.headwordCursors.slice(0, -1);
      const after = nextStack[nextStack.length - 1] ?? null;
      return $.evolve({
        headwordCursors: nextStack,
        expandedWordKey: null,
        senseCursors: [],
        senses: null,
        sensesError: null,
        loadingHeadwords: true,
        headwordsError: null,
      }).run(
        LoadHeadwords.make({
          query: $.model.appliedQuery,
          letter: $.model.selectedLetter,
          after,
        }),
      );
    },
    ToggleHeadword: ($, { wordKey }) => {
      if ($.model.expandedWordKey === wordKey) {
        return $.evolve({
          expandedWordKey: null,
          senseCursors: [],
          senses: null,
          sensesError: null,
          loadingSenses: false,
        });
      }
      return $.evolve({
        expandedWordKey: wordKey,
        senseCursors: [],
        senses: null,
        sensesError: null,
        loadingSenses: true,
      }).run(LoadSenses.make({ wordKey, cursor: null }));
    },
    SensesLoaded: ($, { wordKey, result }) =>
      $.model.expandedWordKey === wordKey
        ? $.evolve({
            loadingSenses: false,
            senses: result,
            sensesError: null,
          })
        : $,
    SensesFailed: ($, { wordKey, message }) =>
      $.model.expandedWordKey === wordKey
        ? $.evolve({ loadingSenses: false, sensesError: message })
        : $,
    NextSenses: ($) => {
      if (
        $.model.loadingSenses ||
        $.model.expandedWordKey === null ||
        $.model.senses === null ||
        $.model.senses.isDone
      ) {
        return $;
      }
      const nextCursor = $.model.senses.continueCursor;
      return $.evolve({
        senseCursors: [...$.model.senseCursors, nextCursor],
        loadingSenses: true,
        sensesError: null,
      }).run(
        LoadSenses.make({
          wordKey: $.model.expandedWordKey,
          cursor: nextCursor,
        }),
      );
    },
    PrevSenses: ($) => {
      if (
        $.model.loadingSenses ||
        $.model.expandedWordKey === null ||
        $.model.senseCursors.length === 0
      ) {
        return $;
      }
      const nextStack = $.model.senseCursors.slice(0, -1);
      const cursor = nextStack[nextStack.length - 1] ?? null;
      return $.evolve({
        senseCursors: nextStack,
        loadingSenses: true,
        sensesError: null,
      }).run(LoadSenses.make({ wordKey: $.model.expandedWordKey, cursor }));
    },
    FallbackPageLoaded: ($, { result }) =>
      $.evolve({
        loadingFallback: false,
        fallbackPage: result,
        fallbackError: null,
      }),
    FallbackPageFailed: ($, { message }) =>
      $.evolve({ loadingFallback: false, fallbackError: message }),
    NextFallbackPage: ($) => {
      if (
        $.model.loadingFallback ||
        $.model.fallbackPage === null ||
        $.model.fallbackPage.isDone
      ) {
        return $;
      }
      const nextCursor = $.model.fallbackPage.continueCursor;
      return $.evolve({
        fallbackCursors: [...$.model.fallbackCursors, nextCursor],
        loadingFallback: true,
        fallbackError: null,
      }).run(LoadFallbackPage.make({ cursor: nextCursor }));
    },
    PrevFallbackPage: ($) => {
      if ($.model.loadingFallback || $.model.fallbackCursors.length === 0) {
        return $;
      }
      const nextStack = $.model.fallbackCursors.slice(0, -1);
      const cursor = nextStack[nextStack.length - 1] ?? null;
      return $.evolve({
        fallbackCursors: nextStack,
        loadingFallback: true,
        fallbackError: null,
      }).run(LoadFallbackPage.make({ cursor }));
    },
    CountMoreMonth: ($) => {
      if ($.model.countingMonth || $.model.monthCursor === null) return $;
      return $.evolve({ countingMonth: true, monthCountError: null }).run(
        LoadMonthCount.make({
          monthStart: $.model.monthStart,
          monthEnd: $.model.monthEnd,
          cursor: $.model.monthCursor,
        }),
      );
    },
    MonthCounted: ($, { result }) =>
      $.evolve({
        countingMonth: false,
        extraMonthCount: $.model.extraMonthCount + result.count,
        monthCursor: result.cursor,
        monthComplete: result.done && !result.partial,
        monthCountError: null,
      }),
    MonthCountFailed: ($, { message }) =>
      $.evolve({ countingMonth: false, monthCountError: message }),
    SortMoreWords: ($) => {
      if ($.model.sortingWords) return $;
      return $.evolve({ sortingWords: true, sortError: null }).run(
        PrepareWords.make({}),
      );
    },
    WordsSorted: ($) =>
      $.evolve({
        sortingWords: false,
        sortError: null,
        loadingSummary: true,
      }).run(makeSummaryCommand()),
    SortFailed: ($, { message }) =>
      $.evolve({ sortingWords: false, sortError: message }),
    LookupDraftChanged: ($, { text }) =>
      $.evolve({ lookupDraft: text, lookupError: null }),
    SubmitLookup: ($) => {
      if ($.model.lookingUp) return $;
      const headword = extractEnglishHeadword($.model.lookupDraft);
      if (headword === null) {
        return $.evolve({
          lookupResult: null,
          lookupError:
            "Choose one English word. The dictionary cannot look up a phrase.",
        });
      }
      return $.evolve({
        lookingUp: true,
        lookupResult: null,
        lookupError: null,
      }).run(LookupEnglishWord.make({ word: headword }));
    },
    LookupSucceeded: ($, { meaning }) =>
      $.evolve({
        lookingUp: false,
        lookupResult: meaning,
        lookupError: null,
      }),
    LookupFailed: ($, { message }) =>
      $.evolve({ lookingUp: false, lookupError: message }),
    PrefillAddWord: ($, { word, sense }) => {
      const needsArticles =
        $.model.status === "signed_in" &&
        !$.model.articlesLoaded &&
        !$.model.loadingArticles;
      const updated = $.evolve({
        tab: 2,
        addWord: word,
        addSense: sense,
        saveWordError: null,
        savedWordNotice: null,
        ...(needsArticles
          ? { loadingArticles: true, articlesError: null }
          : {}),
      });
      return needsArticles ? updated.run(LoadArticlesForAdd.make({})) : updated;
    },
    ArticlesLoaded: ($, { articles }) =>
      $.evolve({
        loadingArticles: false,
        articlesLoaded: true,
        articles,
        articlesError: null,
        addArticleId:
          $.model.addArticleId !== null &&
          articles.some((item) => item._id === $.model.addArticleId)
            ? $.model.addArticleId
            : (articles[0]?._id ?? null),
      }),
    ArticlesFailed: ($, { message }) =>
      $.evolve({ loadingArticles: false, articlesError: message }),
    RetryArticles: ($) =>
      $.model.loadingArticles
        ? $
        : $.evolve({ loadingArticles: true, articlesError: null }).run(
            LoadArticlesForAdd.make({}),
          ),
    ToggleArticlePicker: ($) =>
      $.evolve({ pickingArticle: !$.model.pickingArticle }),
    SelectAddArticle: ($, { articleId }) =>
      $.evolve({ addArticleId: articleId, pickingArticle: false }),
    AddWordChanged: ($, { text }) =>
      $.model.savingWord
        ? $
        : $.evolve({
            addWord: text,
            saveWordError: null,
            savedWordNotice: null,
          }),
    AddSenseChanged: ($, { text }) =>
      $.model.savingWord
        ? $
        : $.evolve({
            addSense: text,
            saveWordError: null,
            savedWordNotice: null,
          }),
    AddSentenceChanged: ($, { text }) =>
      $.model.savingWord
        ? $
        : $.evolve({
            addSentence: text,
            saveWordError: null,
            savedWordNotice: null,
          }),
    SubmitAddWord: ($) => {
      if ($.model.savingWord) return $;
      const word = $.model.addWord.trim();
      const sense = $.model.addSense.trim();
      if (word.length === 0) {
        return $.evolve({ saveWordError: "Enter a word to save." });
      }
      if (sense.length === 0) {
        return $.evolve({ saveWordError: "Enter a definition to save." });
      }
      if ($.model.addArticleId === null) {
        return $.evolve({
          saveWordError: "Choose an article from your library first.",
        });
      }
      return $.evolve({
        savingWord: true,
        saveWordError: null,
        savedWordNotice: null,
      }).run(
        RecordLookupWord.make({
          articleId: $.model.addArticleId,
          word,
          sense,
          sentence: $.model.addSentence.trim(),
        }),
      );
    },
    WordAdded: ($, { word }) =>
      $.evolve({
        savingWord: false,
        addWord: "",
        addSense: "",
        addSentence: "",
        saveWordError: null,
        savedWordNotice: `Saved "${word}" to your dictionary.`,
        loadingSummary: true,
      }).run(makeSummaryCommand()),
    AddWordFailed: ($, { message }) =>
      $.evolve({ savingWord: false, saveWordError: message }),
  },
  view: (h, model) => {
    const searchTooLong = utf8ByteLength(model.searchDraft) > 256;
    const activeLetters =
      model.summary !== null
        ? model.summary.letters.filter((item) => item.hasWords)
        : [];
    const fallbackEntries =
      model.fallbackPage !== null
        ? model.fallbackPage.page.filter((entry) =>
            matchesQuery(entry, model.appliedQuery),
          )
        : [];
    const selectedArticle =
      model.addArticleId !== null
        ? (model.articles.find((item) => item._id === model.addArticleId) ??
          null)
        : null;

    return page(h).children(
      scrollBody(h).children(
        h.view
          .style({
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
          })
          .children(
            h.view
              .style({ flexDirection: "row", gap: 12 })
              .children(
                h.props.canGoBack && button(h, "Back", Message.Back()),
                button(h, "Your reading", Message.OpenReadingRoom()),
              ),
            button(h, "Refresh", Message.Refresh(), {
              disabled: model.loadingSummary,
            }),
          ),
        heading(h, "Dictionary"),
        model.status === null &&
          model.loadingSummary &&
          caption(h, "Opening your dictionary..."),
        model.status === "no_server" &&
          h.view.style({ gap: 12 }).children(
            body(h, "Connect your account to see your dictionary."),
            button(h, "Connect your account", Message.OpenServer(), {
              primary: true,
            }),
          ),
        model.status === "signed_out" &&
          h.view
            .style({ gap: 12 })
            .children(
              body(h, "Sign in to see your dictionary."),
              button(h, "Sign in", Message.OpenSignIn(), { primary: true }),
            ),
        model.status === "offline" &&
          h.view
            .style({ gap: 12 })
            .children(
              alert(
                h,
                "Could not reach your server. Check your connection and try again.",
              ),
              button(h, "Try again", Message.Refresh()),
            ),
        model.status === "signed_in" &&
          h.view.style({ gap: 18 }).children(
            Segmented(h, {
              props: {
                segments: TABS,
                selected: model.tab,
              },
              onChange: ({ index }) => Message.SelectTab({ index }),
            }),
            model.tab === 0 &&
              h.view.style({ gap: 16 }).children(
                h.view.style({ gap: 10 }).children(
                  h.input
                    .prop("testID", "dictionary-search")
                    .prop("accessibilityLabel", "Search words and meanings")
                    .prop("value", model.searchDraft)
                    .prop("placeholder", "Search words and meanings")
                    .prop("placeholderTextColor", colors.soft)
                    .prop("autoCapitalize", "none")
                    .prop("autoCorrect", false)
                    .style(inputStyle)
                    .on("input", ({ value }) =>
                      Message.SearchDraftChanged({ text: value }),
                    ),
                  h.view.style({ flexDirection: "row", gap: 12 }).children(
                    button(h, "Search", Message.SubmitSearch(), {
                      primary: true,
                      disabled: searchTooLong || model.loadingHeadwords,
                    }),
                    (model.searchDraft.length > 0 ||
                      model.appliedQuery.length > 0) &&
                      button(h, "Clear", Message.ClearSearch()),
                  ),
                  searchTooLong && alert(h, "Shorten your search."),
                ),
                model.loadingSummary && caption(h, "Loading dictionary..."),
                model.summaryError !== null &&
                  h.view
                    .style({ gap: 8 })
                    .children(
                      alert(
                        h,
                        `Could not load dictionary. ${model.summaryError}`,
                      ),
                      button(h, "Try again", Message.Refresh()),
                    ),
                model.summary !== null &&
                  model.summary.complete &&
                  model.summary.total === 0 &&
                  h.view
                    .style({ gap: 12 })
                    .children(
                      section(h, "No words yet"),
                      body(
                        h,
                        "Look up a word or choose Define while reading an article to save a word with its sentence.",
                      ),
                      h.view
                        .style({ flexDirection: "row", gap: 12 })
                        .children(
                          button(
                            h,
                            "Look up a word",
                            Message.SelectTab({ index: 1 }),
                            { primary: true },
                          ),
                          button(
                            h,
                            "Add a word",
                            Message.SelectTab({ index: 2 }),
                          ),
                        ),
                    ),
                model.summary !== null &&
                  (!model.summary.complete || model.summary.total > 0) &&
                  h.view.style({ gap: 14 }).children(
                    h.view.style({ gap: 6 }).children(
                      h.text
                        .style({
                          color: colors.ink,
                          fontSize: 19,
                          fontWeight: "600",
                        })
                        .children(
                          `${model.summary.complete ? "" : "At least "}${plural(model.summary.total, "word")} · ${model.monthComplete ? "" : "at least "}${model.summary.month + model.extraMonthCount} new this month`,
                        ),
                      model.summary.complete &&
                        !model.monthComplete &&
                        model.monthCursor !== null &&
                        h.view
                          .style({ gap: 6 })
                          .children(
                            button(
                              h,
                              model.countingMonth
                                ? "Counting..."
                                : "Count more words",
                              Message.CountMoreMonth(),
                              { disabled: model.countingMonth },
                            ),
                            model.monthCountError !== null &&
                              alert(h, model.monthCountError),
                          ),
                    ),
                    !model.summary.complete &&
                      h.view
                        .style({ gap: 8 })
                        .children(
                          caption(
                            h,
                            "Your older words are not sorted yet. Search covers only the page below.",
                          ),
                          button(
                            h,
                            model.sortingWords
                              ? "Sorting words..."
                              : "Sort more words",
                            Message.SortMoreWords(),
                            { disabled: model.sortingWords },
                          ),
                          model.sortError !== null && alert(h, model.sortError),
                        ),
                    model.summary.complete &&
                      activeLetters.length > 0 &&
                      h.scroll
                        .prop("horizontal", true)
                        .prop("showsHorizontalScrollIndicator", false)
                        .prop("contentContainerStyle", { gap: 8 })
                        .children(
                          ...[
                            "",
                            ...activeLetters.map((item) => item.letter),
                          ].map((letter) => {
                            const selected = model.selectedLetter === letter;
                            return Pressable(h, {
                              onPress: Message.SelectLetter({ letter }),
                            })
                              .key(letter.length === 0 ? "all" : letter)
                              .prop("role", "button")
                              .prop(
                                "accessibilityLabel",
                                letter.length === 0 ? "All letters" : letter,
                              )
                              .style({
                                paddingHorizontal: 14,
                                paddingVertical: 8,
                                borderRadius: 16,
                                borderWidth: 1,
                                borderColor: selected
                                  ? colors.ink
                                  : colors.line,
                                backgroundColor: selected
                                  ? colors.ink
                                  : colors.paper,
                              })
                              .children(
                                h.text
                                  .style({
                                    color: selected ? colors.paper : colors.ink,
                                    fontSize: 15,
                                    fontWeight: selected ? "600" : "400",
                                  })
                                  .children(
                                    letter.length === 0 ? "All" : letter,
                                  ),
                              );
                          }),
                        ),
                    model.summary.complete &&
                      h.view.style({ gap: 12 }).children(
                        model.loadingHeadwords &&
                          caption(h, "Loading words..."),
                        model.headwordsError !== null &&
                          h.view
                            .style({ gap: 8 })
                            .children(
                              alert(
                                h,
                                `Could not load words. ${model.headwordsError}`,
                              ),
                              button(h, "Try again", Message.Refresh()),
                            ),
                        model.headwords !== null &&
                          h.view.style({ gap: 12 }).children(
                            model.headwords.partial &&
                              h.view
                                .style({ gap: 4 })
                                .children(
                                  caption(h, "Some words may be missing."),
                                  button(h, "Check again", Message.Refresh()),
                                ),
                            model.headwords.page.length === 0 &&
                              caption(
                                h,
                                noMatches(
                                  model.headwords.done &&
                                    !model.headwords.partial,
                                  model.headwordCursors.length === 0,
                                ),
                              ),
                            ...model.headwords.page.map((head) => {
                              const expanded =
                                model.expandedWordKey === head.wordKey;
                              return h.view
                                .key(head.wordKey)
                                .style({
                                  gap: 8,
                                  paddingBottom: 14,
                                  borderBottomWidth: 1,
                                  borderColor: colors.line,
                                })
                                .children(
                                  Pressable(h, {
                                    props: { pressedStyle: { opacity: 0.7 } },
                                    onPress: Message.ToggleHeadword({
                                      wordKey: head.wordKey,
                                    }),
                                  })
                                    .prop("role", "button")
                                    .prop("accessibilityLabel", head.wordKey)
                                    .style({ gap: 4, paddingVertical: 4 })
                                    .children(
                                      h.text
                                        .style({
                                          color: colors.ink,
                                          fontSize: 21,
                                          fontWeight: "600",
                                        })
                                        .children(head.wordKey),
                                      !expanded &&
                                        h.text
                                          .prop("numberOfLines", 3)
                                          .style({
                                            color: colors.soft,
                                            fontSize: 15,
                                            lineHeight: 21,
                                          })
                                          .children(head.preview),
                                      head.occurrences > 1 &&
                                        caption(
                                          h,
                                          `Looked up ${head.occurrences} times`,
                                        ),
                                    ),
                                  expanded &&
                                    h.view
                                      .style({
                                        gap: 12,
                                        paddingLeft: 12,
                                        borderLeftWidth: 2,
                                        borderColor: colors.line,
                                      })
                                      .children(
                                        model.loadingSenses &&
                                          caption(h, "Loading definitions..."),
                                        model.sensesError !== null &&
                                          h.view.style({ gap: 6 }).children(
                                            alert(
                                              h,
                                              `Could not load definitions. ${model.sensesError}`,
                                            ),
                                            button(
                                              h,
                                              "Try again",
                                              Message.ToggleHeadword({
                                                wordKey: head.wordKey,
                                              }),
                                            ),
                                          ),
                                        model.senses !== null &&
                                          h.view.style({ gap: 14 }).children(
                                            model.senses.partial === true &&
                                              caption(
                                                h,
                                                "Some words may be missing.",
                                              ),
                                            model.senses.page.length === 0 &&
                                              caption(
                                                h,
                                                "No definitions on this page.",
                                              ),
                                            ...model.senses.page.map((entry) =>
                                              h.view
                                                .key(entry._id)
                                                .style({ gap: 6 })
                                                .children(
                                                  body(h, entry.sense),
                                                  entry.sentence.length > 0 &&
                                                    h.text
                                                      .style({
                                                        color: colors.soft,
                                                        fontSize: 15,
                                                        lineHeight: 21,
                                                        fontStyle: "italic",
                                                      })
                                                      .children(entry.sentence),
                                                  !entry.articleGone
                                                    ? button(
                                                        h,
                                                        entry.articleTitle ??
                                                          "Open original",
                                                        Message.OpenArticle({
                                                          articleId:
                                                            entry.articleId,
                                                        }),
                                                      )
                                                    : caption(
                                                        h,
                                                        "The original article was removed.",
                                                      ),
                                                  caption(
                                                    h,
                                                    formatTimestampDate(
                                                      entry.createdAt,
                                                    ),
                                                  ),
                                                ),
                                            ),
                                            (model.senseCursors.length > 0 ||
                                              !model.senses.isDone) &&
                                              h.view
                                                .style({
                                                  flexDirection: "row",
                                                  gap: 12,
                                                })
                                                .children(
                                                  model.senseCursors.length >
                                                    0 &&
                                                    button(
                                                      h,
                                                      "Previous",
                                                      Message.PrevSenses(),
                                                      {
                                                        disabled:
                                                          model.loadingSenses,
                                                      },
                                                    ),
                                                  !model.senses.isDone &&
                                                    button(
                                                      h,
                                                      "Next definitions",
                                                      Message.NextSenses(),
                                                      {
                                                        disabled:
                                                          model.loadingSenses,
                                                      },
                                                    ),
                                                ),
                                          ),
                                      ),
                                );
                            }),
                            (model.headwordCursors.length > 0 ||
                              (!model.headwords.done &&
                                model.headwords.after !== null)) &&
                              h.view
                                .style({ flexDirection: "row", gap: 12 })
                                .children(
                                  model.headwordCursors.length > 0 &&
                                    button(
                                      h,
                                      "Previous",
                                      Message.PrevHeadwords(),
                                      { disabled: model.loadingHeadwords },
                                    ),
                                  !model.headwords.done &&
                                    model.headwords.after !== null &&
                                    button(
                                      h,
                                      model.appliedQuery.length === 0
                                        ? "Next words"
                                        : "Keep searching",
                                      Message.NextHeadwords(),
                                      { disabled: model.loadingHeadwords },
                                    ),
                                ),
                          ),
                      ),
                    !model.summary.complete &&
                      h.view.style({ gap: 12 }).children(
                        model.loadingFallback &&
                          caption(h, "Loading definitions..."),
                        model.fallbackError !== null &&
                          h.view
                            .style({ gap: 8 })
                            .children(
                              alert(
                                h,
                                `Could not load definitions. ${model.fallbackError}`,
                              ),
                              button(h, "Try again", Message.Refresh()),
                            ),
                        model.fallbackPage !== null &&
                          h.view.style({ gap: 14 }).children(
                            fallbackEntries.length === 0 &&
                              caption(
                                h,
                                "No matching definitions on this page.",
                              ),
                            ...fallbackEntries.map((entry) =>
                              h.view
                                .key(entry._id)
                                .style({
                                  gap: 6,
                                  paddingBottom: 14,
                                  borderBottomWidth: 1,
                                  borderColor: colors.line,
                                })
                                .children(
                                  h.text
                                    .style({
                                      color: colors.ink,
                                      fontSize: 20,
                                      fontWeight: "600",
                                    })
                                    .children(entry.word),
                                  body(h, entry.sense),
                                  entry.sentence.length > 0 &&
                                    h.text
                                      .style({
                                        color: colors.soft,
                                        fontSize: 15,
                                        lineHeight: 21,
                                        fontStyle: "italic",
                                      })
                                      .children(entry.sentence),
                                  !entry.articleGone
                                    ? button(
                                        h,
                                        entry.articleTitle ?? "Open original",
                                        Message.OpenArticle({
                                          articleId: entry.articleId,
                                        }),
                                      )
                                    : caption(
                                        h,
                                        "The original article was removed.",
                                      ),
                                  caption(
                                    h,
                                    formatTimestampDate(entry.createdAt),
                                  ),
                                ),
                            ),
                            (model.fallbackCursors.length > 0 ||
                              !model.fallbackPage.isDone) &&
                              h.view
                                .style({ flexDirection: "row", gap: 12 })
                                .children(
                                  model.fallbackCursors.length > 0 &&
                                    button(
                                      h,
                                      "Previous",
                                      Message.PrevFallbackPage(),
                                      { disabled: model.loadingFallback },
                                    ),
                                  !model.fallbackPage.isDone &&
                                    button(
                                      h,
                                      "Next definitions",
                                      Message.NextFallbackPage(),
                                      { disabled: model.loadingFallback },
                                    ),
                                ),
                          ),
                      ),
                  ),
              ),
            model.tab === 1 &&
              h.view.style({ gap: 14 }).children(
                section(h, "Look up a word"),
                caption(h, "Enter one English word to look up its meanings."),
                h.input
                  .prop("testID", "dictionary-lookup-input")
                  .prop("accessibilityLabel", "Word to look up")
                  .prop("value", model.lookupDraft)
                  .prop("placeholder", "Enter one English word")
                  .prop("placeholderTextColor", colors.soft)
                  .prop("autoCapitalize", "none")
                  .prop("autoCorrect", false)
                  .prop("editable", !model.lookingUp)
                  .style(inputStyle)
                  .on("input", ({ value }) =>
                    Message.LookupDraftChanged({ text: value }),
                  ),
                button(
                  h,
                  model.lookingUp ? "Looking up..." : "Look up",
                  Message.SubmitLookup(),
                  {
                    primary: true,
                    disabled:
                      model.lookingUp || model.lookupDraft.trim().length === 0,
                  },
                ),
                model.lookingUp && caption(h, "Checking English dictionary..."),
                model.lookupError !== null &&
                  h.view
                    .style({ gap: 8 })
                    .children(
                      alert(h, model.lookupError),
                      button(h, "Try again", Message.SubmitLookup()),
                    ),
                model.lookupResult !== null &&
                  h.view.style({ gap: 14 }).children(
                    divider(h),
                    h.text
                      .style({
                        color: colors.ink,
                        fontSize: 24,
                        fontWeight: "600",
                      })
                      .children(model.lookupResult.word),
                    model.lookupResult.entries.length === 0 &&
                      caption(
                        h,
                        `No English dictionary entry found for "${model.lookupResult.word}".`,
                      ),
                    ...model.lookupResult.entries.map((entry, entryIndex) =>
                      h.view
                        .key(`entry-${entryIndex}`)
                        .style({ gap: 10 })
                        .children(
                          entry.phonetic.length > 0 &&
                            caption(h, entry.phonetic),
                          ...entry.meanings.map((meaning, meaningIndex) =>
                            h.view
                              .key(`meaning-${entryIndex}-${meaningIndex}`)
                              .style({ gap: 8 })
                              .children(
                                h.text
                                  .style({
                                    color: colors.soft,
                                    fontSize: 15,
                                    fontWeight: "600",
                                  })
                                  .children(meaning.partOfSpeech),
                                ...meaning.definitions.map(
                                  (definition, defIndex) =>
                                    h.view
                                      .key(
                                        `def-${entryIndex}-${meaningIndex}-${defIndex}`,
                                      )
                                      .style({
                                        gap: 6,
                                        paddingBottom: 10,
                                        borderBottomWidth: 1,
                                        borderColor: colors.line,
                                      })
                                      .children(
                                        body(h, definition),
                                        button(
                                          h,
                                          "Save to dictionary",
                                          Message.PrefillAddWord({
                                            word:
                                              model.lookupResult !== null
                                                ? model.lookupResult.word
                                                : "",
                                            sense: definition,
                                          }),
                                        ),
                                      ),
                                ),
                              ),
                          ),
                          caption(h, `Source: ${entry.license.name}`),
                        ),
                    ),
                  ),
              ),
            model.tab === 2 &&
              h.view.style({ gap: 14 }).children(
                section(h, "Add a word"),
                caption(
                  h,
                  "Save a word with its definition and source article.",
                ),
                model.savedWordNotice !== null &&
                  h.view.style({ gap: 8 }).children(
                    h.text
                      .style({
                        color: colors.ink,
                        fontSize: 16,
                        fontWeight: "600",
                      })
                      .children(model.savedWordNotice),
                    button(
                      h,
                      "View saved words",
                      Message.SelectTab({ index: 0 }),
                    ),
                  ),
                model.loadingArticles && caption(h, "Loading your articles..."),
                model.articlesError !== null &&
                  h.view
                    .style({ gap: 8 })
                    .children(
                      alert(
                        h,
                        `Could not load your articles. ${model.articlesError}`,
                      ),
                      button(h, "Try again", Message.RetryArticles()),
                    ),
                model.articlesLoaded &&
                  model.articles.length === 0 &&
                  h.view.style({ gap: 10 }).children(
                    caption(
                      h,
                      "Add an article to your library before saving a word here.",
                    ),
                    button(h, "Add a link", Message.OpenAddLink(), {
                      primary: true,
                    }),
                  ),
                model.articles.length > 0 &&
                  h.view.style({ gap: 12 }).children(
                    h.view.style({ gap: 6 }).children(
                      caption(h, "Article"),
                      body(
                        h,
                        selectedArticle !== null
                          ? selectedArticle.title
                          : "Choose an article",
                      ),
                      button(
                        h,
                        model.pickingArticle
                          ? "Hide articles"
                          : "Choose article",
                        Message.ToggleArticlePicker(),
                        { disabled: model.savingWord },
                      ),
                      model.pickingArticle &&
                        h.view.style({ gap: 6 }).children(
                          ...model.articles.map((article) =>
                            Pressable(h, {
                              props: { pressedStyle: { opacity: 0.7 } },
                              onPress: Message.SelectAddArticle({
                                articleId: article._id,
                              }),
                            })
                              .key(article._id)
                              .prop("role", "button")
                              .style({
                                paddingVertical: 10,
                                paddingHorizontal: 12,
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor:
                                  model.addArticleId === article._id
                                    ? colors.ink
                                    : colors.line,
                              })
                              .children(
                                h.text
                                  .style({
                                    color: colors.ink,
                                    fontSize: 16,
                                    fontWeight:
                                      model.addArticleId === article._id
                                        ? "600"
                                        : "400",
                                  })
                                  .children(article.title),
                              ),
                          ),
                        ),
                    ),
                    h.input
                      .prop("testID", "dictionary-add-word")
                      .prop("accessibilityLabel", "Word")
                      .prop("value", model.addWord)
                      .prop("placeholder", "Word")
                      .prop("placeholderTextColor", colors.soft)
                      .prop("autoCapitalize", "none")
                      .prop("autoCorrect", false)
                      .prop("editable", !model.savingWord)
                      .style(inputStyle)
                      .on("input", ({ value }) =>
                        Message.AddWordChanged({ text: value }),
                      ),
                    h.input
                      .prop("testID", "dictionary-add-sense")
                      .prop("accessibilityLabel", "Definition")
                      .prop("value", model.addSense)
                      .prop("placeholder", "Definition")
                      .prop("placeholderTextColor", colors.soft)
                      .prop("multiline", true)
                      .prop("editable", !model.savingWord)
                      .style({
                        ...inputStyle,
                        minHeight: 88,
                        textAlignVertical: "top",
                      })
                      .on("input", ({ value }) =>
                        Message.AddSenseChanged({ text: value }),
                      ),
                    h.input
                      .prop("testID", "dictionary-add-sentence")
                      .prop("accessibilityLabel", "Sentence")
                      .prop("value", model.addSentence)
                      .prop(
                        "placeholder",
                        "Sentence from the article (optional)",
                      )
                      .prop("placeholderTextColor", colors.soft)
                      .prop("multiline", true)
                      .prop("editable", !model.savingWord)
                      .style({
                        ...inputStyle,
                        minHeight: 88,
                        textAlignVertical: "top",
                      })
                      .on("input", ({ value }) =>
                        Message.AddSentenceChanged({ text: value }),
                      ),
                    model.saveWordError !== null &&
                      alert(h, model.saveWordError),
                    button(
                      h,
                      model.savingWord ? "Saving..." : "Save word",
                      Message.SubmitAddWord(),
                      {
                        primary: true,
                        disabled:
                          model.savingWord ||
                          model.addWord.trim().length === 0 ||
                          model.addSense.trim().length === 0 ||
                          model.addArticleId === null,
                      },
                    ),
                  ),
              ),
          ),
      ),
    );
  },
});

export const DictionaryScreen = Component.provide(
  DictionaryView,
  Layer.mergeAll(
    LoadSummary.layer,
    LoadHeadwords.layer,
    LoadSenses.layer,
    LoadFallbackPage.layer,
    LoadMonthCount.layer,
    PrepareWords.layer,
    LookupEnglishWord.layer,
    LoadArticlesForAdd.layer,
    RecordLookupWord.layer,
  ),
);
