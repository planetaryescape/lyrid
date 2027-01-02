import type { Native } from "@effect/ui-native";
import { Pressable } from "@effect/ui-native/kit";
import { Effect, Schema } from "effect";
import { AccountApi } from "../../account/AccountApi";
import { nativeButtons } from "../../ui/native";
import {
  emptyState,
  field,
  filledButton,
  hairline,
  loading,
  problem,
  searchField,
  sheet,
  symbol,
  text,
  textButton,
  title,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { formatTimestampDate, plural, utf8ByteLength } from "./roomHelpers";

export const LetterStatus = Schema.Struct({
  letter: Schema.String,
  hasWords: Schema.Boolean,
});

export const DictionarySummary = Schema.Struct({
  total: Schema.Finite,
  complete: Schema.Boolean,
  month: Schema.Finite,
  monthCursor: Schema.NullOr(Schema.String),
  monthComplete: Schema.Boolean,
  letters: Schema.Array(LetterStatus),
});

export const MonthCountResult = Schema.Struct({
  count: Schema.Finite,
  done: Schema.Boolean,
  cursor: Schema.NullOr(Schema.String),
  partial: Schema.Boolean,
});

export const Headword = Schema.Struct({
  wordKey: Schema.String,
  preview: Schema.String,
  occurrences: Schema.Finite,
});

export const HeadwordsResult = Schema.Struct({
  page: Schema.Array(Headword),
  done: Schema.Boolean,
  after: Schema.NullOr(Schema.String),
  partial: Schema.Boolean,
});

export const LookupItem = Schema.Struct({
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

export const SensesResult = Schema.Struct({
  page: Schema.Array(LookupItem),
  isDone: Schema.Boolean,
  continueCursor: Schema.String,
  partial: Schema.optionalKey(Schema.Boolean),
});

export const PrepareResult = Schema.Struct({
  complete: Schema.Boolean,
  inactive: Schema.Boolean,
  processed: Schema.Finite,
});

export const EnglishMeaning = Schema.Struct({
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

export const ArticleOption = Schema.Struct({
  _id: Schema.String,
  title: Schema.String,
});

export const UpNextArticles = Schema.Struct({
  page: Schema.Array(ArticleOption),
});

export const SavedArticlesPage = Schema.Struct({
  page: Schema.Array(
    Schema.Struct({
      article: ArticleOption,
    }),
  ),
});

export const DictSheet = Schema.Literals(["none", "lookup", "add"]);
export type DictSheet = typeof DictSheet.Type;

export const DictModelFields = {
  dictMonthStart: Schema.Finite,
  dictMonthEnd: Schema.Finite,
  dictLoaded: Schema.Boolean,
  dictLoadingSummary: Schema.Boolean,
  dictSummary: Schema.NullOr(DictionarySummary),
  dictSummaryError: Schema.NullOr(Schema.String),
  dictExtraMonthCount: Schema.Finite,
  dictMonthCursor: Schema.NullOr(Schema.String),
  dictMonthComplete: Schema.Boolean,
  dictCountingMonth: Schema.Boolean,
  dictMonthCountError: Schema.NullOr(Schema.String),
  dictSortingWords: Schema.Boolean,
  dictSortError: Schema.NullOr(Schema.String),
  dictSearchDraft: Schema.String,
  dictAppliedQuery: Schema.String,
  dictSelectedLetter: Schema.String,
  dictHeadwordCursors: Schema.Array(Schema.String),
  dictLoadingHeadwords: Schema.Boolean,
  dictHeadwords: Schema.NullOr(HeadwordsResult),
  dictHeadwordsError: Schema.NullOr(Schema.String),
  dictExpandedWordKey: Schema.NullOr(Schema.String),
  dictSenseCursors: Schema.Array(Schema.String),
  dictLoadingSenses: Schema.Boolean,
  dictSenses: Schema.NullOr(SensesResult),
  dictSensesError: Schema.NullOr(Schema.String),
  dictFallbackCursors: Schema.Array(Schema.String),
  dictLoadingFallback: Schema.Boolean,
  dictFallbackPage: Schema.NullOr(SensesResult),
  dictFallbackError: Schema.NullOr(Schema.String),
  dictSheet: DictSheet,
  dictLookupDraft: Schema.String,
  dictLookingUp: Schema.Boolean,
  dictLookupResult: Schema.NullOr(EnglishMeaning),
  dictLookupError: Schema.NullOr(Schema.String),
  dictArticles: Schema.Array(ArticleOption),
  dictLoadingArticles: Schema.Boolean,
  dictArticlesLoaded: Schema.Boolean,
  dictArticlesError: Schema.NullOr(Schema.String),
  dictAddArticleId: Schema.NullOr(Schema.String),
  dictAddWord: Schema.String,
  dictAddSense: Schema.String,
  dictAddSentence: Schema.String,
  dictSavingWord: Schema.Boolean,
  dictSaveWordError: Schema.NullOr(Schema.String),
  dictSavedWordNotice: Schema.NullOr(Schema.String),
};

export type DictState = Schema.Schema.Type<
  Schema.Struct<typeof DictModelFields>
>;

export function initialDictState(
  monthStart: number,
  monthEnd: number,
): DictState {
  return {
    dictMonthStart: monthStart,
    dictMonthEnd: monthEnd,
    dictLoaded: false,
    dictLoadingSummary: false,
    dictSummary: null,
    dictSummaryError: null,
    dictExtraMonthCount: 0,
    dictMonthCursor: null,
    dictMonthComplete: true,
    dictCountingMonth: false,
    dictMonthCountError: null,
    dictSortingWords: false,
    dictSortError: null,
    dictSearchDraft: "",
    dictAppliedQuery: "",
    dictSelectedLetter: "",
    dictHeadwordCursors: [],
    dictLoadingHeadwords: false,
    dictHeadwords: null,
    dictHeadwordsError: null,
    dictExpandedWordKey: null,
    dictSenseCursors: [],
    dictLoadingSenses: false,
    dictSenses: null,
    dictSensesError: null,
    dictFallbackCursors: [],
    dictLoadingFallback: false,
    dictFallbackPage: null,
    dictFallbackError: null,
    dictSheet: "none",
    dictLookupDraft: "",
    dictLookingUp: false,
    dictLookupResult: null,
    dictLookupError: null,
    dictArticles: [],
    dictLoadingArticles: false,
    dictArticlesLoaded: false,
    dictArticlesError: null,
    dictAddArticleId: null,
    dictAddWord: "",
    dictAddSense: "",
    dictAddSentence: "",
    dictSavingWord: false,
    dictSaveWordError: null,
    dictSavedWordNotice: null,
  };
}

export function loadArticlesEffect(api: typeof AccountApi.Service) {
  return Effect.gen(function* () {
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
      return {
        ok: false,
        articles: [],
        error: upNext.error ?? saved.error ?? "Could not load articles.",
      };
    }
    const seen = new Set<string>();
    const combined: Array<typeof ArticleOption.Type> = [];
    for (const item of [...upNext.items, ...saved.items]) {
      if (seen.has(item._id)) continue;
      seen.add(item._id);
      combined.push(item);
    }
    return { ok: true, articles: combined, error: null };
  });
}

function matchesQuery(item: typeof LookupItem.Type, query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) return true;
  return (
    item.word.toLowerCase().includes(trimmed) ||
    item.sense.toLowerCase().includes(trimmed)
  );
}

function noMatchesText(searchedAll: boolean, firstGroup: boolean): string {
  if (!searchedAll) {
    return "No matches in this group. More words remain to search.";
  }
  return firstGroup ? "No words or meanings match." : "No further matches.";
}

export interface RoomDictionaryActions<M> {
  readonly onSearchInput: (text: string) => M;
  readonly onSearchSubmit: M;
  readonly onSearchClear: M;
  readonly onRefresh: M;
  readonly onSelectLetter: (letter: string) => M;
  readonly onToggleHeadword: (wordKey: string) => M;
  readonly onPrevHeadwords: M;
  readonly onNextHeadwords: M;
  readonly onPrevSenses: M;
  readonly onNextSenses: M;
  readonly onPrevFallback: M;
  readonly onNextFallback: M;
  readonly onCountMoreMonth: M;
  readonly onSortMoreWords: M;
  readonly onOpenArticle: (articleId: string) => M;
  readonly onOpenAddLink: M;
  readonly onCloseSheet: M;
  readonly onLookupInput: (text: string) => M;
  readonly onLookupSubmit: M;
  readonly onPrefillAddWord: (word: string, sense: string) => M;
  readonly onRetryArticles: M;
  readonly onSelectAddArticle: (articleId: string) => M;
  readonly onAddWordInput: (text: string) => M;
  readonly onAddSenseInput: (text: string) => M;
  readonly onAddSentenceInput: (text: string) => M;
  readonly onSubmitAddWord: M;
}

export function renderRoomDictionary<M>(
  h: Native.H<M>,
  model: DictState,
  actions: RoomDictionaryActions<M>,
) {
  const searchTooLong = utf8ByteLength(model.dictSearchDraft) > 256;
  const activeLetters =
    model.dictSummary !== null
      ? model.dictSummary.letters.filter((item) => item.hasWords)
      : [];
  const fallbackEntries =
    model.dictFallbackPage !== null
      ? model.dictFallbackPage.page.filter((entry) =>
          matchesQuery(entry, model.dictAppliedQuery),
        )
      : [];

  return h.view.style({ gap: 18 }).children(
    searchField(h, {
      id: "dictionary-search",
      value: model.dictSearchDraft,
      placeholder: "Search words and meanings",
      onInput: actions.onSearchInput,
      onClear: actions.onSearchClear,
      onSubmit: actions.onSearchSubmit,
    }),
    searchTooLong && text(h, "Shorten your search.", type.body, theme.ink),
    model.dictLoadingSummary &&
      model.dictSummary === null &&
      model.dictSummaryError === null &&
      loading(h, "Dictionary"),
    model.dictSummaryError !== null &&
      problem(h, `Couldn’t load dictionary. ${model.dictSummaryError}`, {
        onPress: actions.onRefresh,
      }),
    model.dictSummary !== null &&
      model.dictSummary.complete &&
      model.dictSummary.total === 0 &&
      emptyState(h, {
        symbol: "character.book.closed",
        title: "No words yet",
        detail:
          "Choose Define while reading an account article to save a word with its original sentence.",
      }),
    model.dictSummary !== null &&
      (!model.dictSummary.complete || model.dictSummary.total > 0) &&
      h.view.style({ gap: 16 }).children(
        h.view.style({ gap: 6 }).children(
          text(
            h,
            `${model.dictSummary.complete ? "" : "At least "}${plural(model.dictSummary.total, "word")} · ${model.dictMonthComplete ? "" : "at least "}${model.dictSummary.month + model.dictExtraMonthCount} new this month`,
            { fontFamily: serif, fontSize: 20 },
            theme.ink,
          ),
          model.dictSummary.complete &&
            !model.dictMonthComplete &&
            (model.dictMonthCursor !== null
              ? h.view.style({ gap: 6 }).children(
                  textButton(h, {
                    label: model.dictCountingMonth
                      ? "Counting…"
                      : "Count more words",
                    onPress: actions.onCountMoreMonth,
                    disabled: model.dictCountingMonth,
                  }),
                  model.dictMonthCountError !== null &&
                    problem(h, model.dictMonthCountError),
                )
              : textButton(h, {
                  label: "Count again",
                  onPress: actions.onRefresh,
                })),
        ),
        model.dictSummary.complete &&
          activeLetters.length > 0 &&
          h.view.style({ alignItems: "flex-start" }).children(
            nativeButtons(h, {
              id: "dict-letter",
              look: "text",
              items: [
                {
                  id: "letter",
                  title:
                    model.dictSelectedLetter === ""
                      ? "All letters"
                      : model.dictSelectedLetter,
                  label: "Initial letter",
                  menu: [
                    {
                      items: [
                        {
                          id: "",
                          title: "All letters",
                          checked: model.dictSelectedLetter === "",
                        },
                        ...activeLetters.map((item) => ({
                          id: item.letter,
                          title: item.letter,
                          checked: model.dictSelectedLetter === item.letter,
                        })),
                      ],
                    },
                  ],
                },
              ],
              onSelect: (letter) => actions.onSelectLetter(letter),
            }),
          ),
        !model.dictSummary.complete &&
          h.view.style({ gap: 8 }).children(
            text(
              h,
              "Your older words aren’t sorted yet. Search covers only the page below.",
              type.body,
              theme.ink,
            ),
            textButton(h, {
              label: model.dictSortingWords
                ? "Sorting words…"
                : "Sort more words",
              onPress: actions.onSortMoreWords,
              disabled: model.dictSortingWords,
            }),
            model.dictSortError !== null && problem(h, model.dictSortError),
          ),
        !searchTooLong &&
          model.dictSummary.complete &&
          h.view.style({ gap: 14 }).children(
            model.dictLoadingHeadwords &&
              model.dictHeadwords === null &&
              model.dictHeadwordsError === null &&
              loading(h, "Words"),
            model.dictHeadwordsError !== null &&
              problem(h, `Couldn’t load words. ${model.dictHeadwordsError}`, {
                onPress: actions.onRefresh,
              }),
            model.dictHeadwords !== null &&
              h.view.style({ gap: 14 }).children(
                model.dictHeadwords.partial &&
                  h.view.style({ gap: 4 }).children(
                    text(
                      h,
                      "Some words may be missing.",
                      type.subheadline,
                      theme.muted,
                    ),
                    textButton(h, {
                      label: "Check again",
                      onPress: actions.onRefresh,
                    }),
                  ),
                model.dictHeadwords.page.length === 0 &&
                  text(
                    h,
                    noMatchesText(
                      model.dictHeadwords.done && !model.dictHeadwords.partial,
                      model.dictHeadwordCursors.length === 0,
                    ),
                    type.body,
                    theme.ink,
                  ),
                ...model.dictHeadwords.page.map((head) => {
                  const expanded = model.dictExpandedWordKey === head.wordKey;
                  return h.view
                    .key(head.wordKey)
                    .style({ gap: 10 })
                    .children(
                      hairline(h),
                      Pressable(h, {
                        props: { pressedStyle: { opacity: 0.6 } },
                        onPress: actions.onToggleHeadword(head.wordKey),
                      })
                        .prop("accessible", true)
                        .prop("role", "button")
                        .prop("accessibilityLabel", head.wordKey)
                        .style({
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 12,
                          minHeight: 44,
                        })
                        .children(
                          h.view.style({ flex: 1, gap: 6 }).children(
                            text(
                              h,
                              head.wordKey,
                              {
                                fontFamily: serif,
                                fontSize: 22,
                                fontWeight: "600",
                              },
                              theme.ink,
                            ),
                            !expanded &&
                              text(
                                h,
                                head.preview,
                                type.body,
                                theme.muted,
                              ).prop("numberOfLines", 3),
                            head.occurrences > 1 &&
                              text(
                                h,
                                `Looked up ${head.occurrences} times`,
                                type.footnote,
                                theme.muted,
                              ),
                          ),
                          symbol(
                            h,
                            expanded ? "chevron.down" : "chevron.right",
                            { size: 13, color: theme.muted },
                          ),
                        ),
                      expanded &&
                        h.view.style({ gap: 12, paddingVertical: 6 }).children(
                          model.dictLoadingSenses &&
                            model.dictSenses === null &&
                            model.dictSensesError === null &&
                            loading(h, "Definitions"),
                          model.dictSensesError !== null &&
                            problem(
                              h,
                              `Couldn’t load definitions. ${model.dictSensesError}`,
                              {
                                onPress: actions.onToggleHeadword(head.wordKey),
                              },
                            ),
                          model.dictSenses !== null &&
                            h.view.style({ gap: 16 }).children(
                              model.dictSenses.partial === true &&
                                h.view.style({ gap: 4 }).children(
                                  text(
                                    h,
                                    "Some words may be missing.",
                                    type.subheadline,
                                    theme.muted,
                                  ),
                                  textButton(h, {
                                    label: "Check again",
                                    onPress: actions.onRefresh,
                                  }),
                                ),
                              model.dictSenses.page.length === 0 &&
                                text(
                                  h,
                                  "No matching definitions on this page.",
                                  type.body,
                                  theme.muted,
                                ),
                              ...model.dictSenses.page.map((entry) =>
                                h.view
                                  .key(entry._id)
                                  .style({ gap: 8 })
                                  .children(
                                    text(h, entry.sense, type.body, theme.ink),
                                    entry.sentence.length > 0 &&
                                      text(
                                        h,
                                        entry.sentence,
                                        {
                                          fontFamily: serif,
                                          fontSize: 17,
                                          lineHeight: 23,
                                          fontStyle: "italic",
                                        },
                                        theme.ink,
                                      ),
                                    !entry.articleGone
                                      ? textButton(h, {
                                          label:
                                            entry.articleTitle ??
                                            "Open original",
                                          onPress: actions.onOpenArticle(
                                            entry.articleId,
                                          ),
                                        })
                                      : text(
                                          h,
                                          "The original article was removed.",
                                          type.subheadline,
                                          theme.muted,
                                        ),
                                    text(
                                      h,
                                      formatTimestampDate(entry.createdAt),
                                      type.footnote,
                                      theme.muted,
                                    ),
                                  ),
                              ),
                              (model.dictSenseCursors.length > 0 ||
                                !model.dictSenses.isDone) &&
                                h.view
                                  .style({ flexDirection: "row", gap: 16 })
                                  .children(
                                    model.dictSenseCursors.length > 0 &&
                                      textButton(h, {
                                        label: "Previous",
                                        onPress: actions.onPrevSenses,
                                        disabled: model.dictLoadingSenses,
                                      }),
                                    !model.dictSenses.isDone &&
                                      textButton(h, {
                                        label: "Next definitions",
                                        onPress: actions.onNextSenses,
                                        disabled: model.dictLoadingSenses,
                                      }),
                                  ),
                            ),
                        ),
                    );
                }),
                (model.dictHeadwordCursors.length > 0 ||
                  (!model.dictHeadwords.done &&
                    model.dictHeadwords.after !== null)) &&
                  h.view.style({ flexDirection: "row", gap: 16 }).children(
                    model.dictHeadwordCursors.length > 0 &&
                      textButton(h, {
                        label: "Previous",
                        onPress: actions.onPrevHeadwords,
                        disabled: model.dictLoadingHeadwords,
                      }),
                    !model.dictHeadwords.done &&
                      model.dictHeadwords.after !== null &&
                      textButton(h, {
                        label:
                          model.dictAppliedQuery.length === 0
                            ? "Next words"
                            : "Keep searching",
                        onPress: actions.onNextHeadwords,
                        disabled: model.dictLoadingHeadwords,
                      }),
                  ),
              ),
          ),
        !searchTooLong &&
          !model.dictSummary.complete &&
          h.view.style({ gap: 14 }).children(
            model.dictLoadingFallback &&
              model.dictFallbackPage === null &&
              model.dictFallbackError === null &&
              loading(h, "Definitions"),
            model.dictFallbackError !== null &&
              problem(
                h,
                `Couldn’t load definitions. ${model.dictFallbackError}`,
                { onPress: actions.onRefresh },
              ),
            model.dictFallbackPage !== null &&
              h.view.style({ gap: 16 }).children(
                fallbackEntries.length === 0 &&
                  text(
                    h,
                    "No matching definitions on this page.",
                    type.body,
                    theme.muted,
                  ),
                ...fallbackEntries.map((entry) =>
                  h.view
                    .key(entry._id)
                    .style({ gap: 8 })
                    .children(
                      hairline(h),
                      text(
                        h,
                        entry.word,
                        { fontFamily: serif, fontSize: 22 },
                        theme.ink,
                      ),
                      text(h, entry.sense, type.body, theme.ink),
                      entry.sentence.length > 0 &&
                        text(
                          h,
                          entry.sentence,
                          {
                            fontFamily: serif,
                            fontSize: 17,
                            lineHeight: 23,
                            fontStyle: "italic",
                          },
                          theme.ink,
                        ),
                      !entry.articleGone
                        ? textButton(h, {
                            label: entry.articleTitle ?? "Open original",
                            onPress: actions.onOpenArticle(entry.articleId),
                          })
                        : text(
                            h,
                            "The original article was removed.",
                            type.subheadline,
                            theme.muted,
                          ),
                      text(
                        h,
                        formatTimestampDate(entry.createdAt),
                        type.footnote,
                        theme.muted,
                      ),
                    ),
                ),
                (model.dictFallbackCursors.length > 0 ||
                  !model.dictFallbackPage.isDone) &&
                  h.view.style({ flexDirection: "row", gap: 16 }).children(
                    model.dictFallbackCursors.length > 0 &&
                      textButton(h, {
                        label: "Previous",
                        onPress: actions.onPrevFallback,
                        disabled: model.dictLoadingFallback,
                      }),
                    !model.dictFallbackPage.isDone &&
                      textButton(h, {
                        label: "Next definitions",
                        onPress: actions.onNextFallback,
                        disabled: model.dictLoadingFallback,
                      }),
                  ),
              ),
          ),
      ),
  );
}

export function renderDictionarySheets<M>(
  h: Native.H<M>,
  model: DictState,
  actions: RoomDictionaryActions<M>,
) {
  const selectedArticle =
    model.dictAddArticleId !== null
      ? (model.dictArticles.find(
          (item) => item._id === model.dictAddArticleId,
        ) ?? null)
      : null;

  if (model.dictSheet === "lookup") {
    return sheet(h, {
      title: "Look up a word",
      onClose: actions.onCloseSheet,
      children: [
        field(h, {
          id: "dictionary-lookup-input",
          label: "English word",
          value: model.dictLookupDraft,
          placeholder: "Enter one English word",
          onInput: actions.onLookupInput,
        }),
        filledButton(h, {
          label: model.dictLookingUp ? "Looking up…" : "Look up",
          onPress: actions.onLookupSubmit,
          disabled:
            model.dictLookingUp || model.dictLookupDraft.trim().length === 0,
        }),
        model.dictLookingUp && loading(h, "Checking English dictionary…"),
        model.dictLookupError !== null &&
          problem(h, model.dictLookupError, {
            onPress: actions.onLookupSubmit,
          }),
        model.dictLookupResult !== null &&
          h.view.style({ gap: 14 }).children(
            hairline(h),
            title(h, model.dictLookupResult.word, type.title2),
            model.dictLookupResult.entries.length === 0 &&
              text(
                h,
                `No English dictionary entry found for “${model.dictLookupResult.word}”.`,
                type.body,
                theme.muted,
              ),
            ...model.dictLookupResult.entries.map((entry, entryIndex) =>
              h.view
                .key(`entry-${entryIndex}`)
                .style({ gap: 10 })
                .children(
                  entry.phonetic.length > 0 &&
                    text(h, entry.phonetic, type.subheadline, theme.muted),
                  ...entry.meanings.map((meaning, meaningIndex) =>
                    h.view
                      .key(`meaning-${entryIndex}-${meaningIndex}`)
                      .style({ gap: 8 })
                      .children(
                        text(
                          h,
                          meaning.partOfSpeech,
                          { ...type.subheadline, fontWeight: "500" },
                          theme.soft,
                        ),
                        ...meaning.definitions.map((definition, defIndex) =>
                          h.view
                            .key(
                              `def-${entryIndex}-${meaningIndex}-${defIndex}`,
                            )
                            .style({
                              gap: 6,
                              paddingBottom: 10,
                              borderBottomWidth: 1,
                              borderBottomColor: theme.separator,
                            })
                            .children(
                              text(
                                h,
                                definition,
                                {
                                  fontFamily: serif,
                                  fontSize: 17,
                                  lineHeight: 24,
                                },
                                theme.ink,
                              ),
                              textButton(h, {
                                label: "Save to dictionary",
                                onPress: actions.onPrefillAddWord(
                                  model.dictLookupResult !== null
                                    ? model.dictLookupResult.word
                                    : "",
                                  definition,
                                ),
                              }),
                            ),
                        ),
                      ),
                  ),
                  text(
                    h,
                    `From Free Dictionary API · ${entry.license.name}`,
                    type.footnote,
                    theme.muted,
                  ),
                ),
            ),
          ),
      ],
    });
  }

  if (model.dictSheet === "add") {
    return sheet(h, {
      title: "Add a word",
      onClose: actions.onCloseSheet,
      children: [
        model.dictSavedWordNotice !== null &&
          text(h, model.dictSavedWordNotice, type.headline, theme.ink),
        model.dictLoadingArticles &&
          model.dictArticles.length === 0 &&
          model.dictArticlesError === null &&
          loading(h, "Loading your articles…"),
        model.dictArticlesError !== null &&
          problem(
            h,
            `Couldn’t load your articles. ${model.dictArticlesError}`,
            {
              onPress: actions.onRetryArticles,
            },
          ),
        model.dictArticlesLoaded &&
          model.dictArticles.length === 0 &&
          emptyState(h, {
            symbol: "doc.text",
            title: "No articles yet",
            detail: "Add an article to your library before saving a word here.",
            action: {
              label: "Add a link",
              onPress: actions.onOpenAddLink,
            },
          }),
        model.dictArticles.length > 0 &&
          h.view.style({ gap: 14 }).children(
            h.view.style({ gap: 4, alignItems: "flex-start" }).children(
              text(h, "Article", type.subheadline, theme.soft),
              nativeButtons(h, {
                id: "dict-add-article",
                look: "text",
                items: [
                  {
                    id: "article",
                    title:
                      selectedArticle !== null
                        ? selectedArticle.title
                        : "Choose an article",
                    label: "Article",
                    menu: [
                      {
                        items: model.dictArticles.map((article) => ({
                          id: article._id,
                          title: article.title,
                          checked: model.dictAddArticleId === article._id,
                        })),
                      },
                    ],
                  },
                ],
                onSelect: (articleId) => actions.onSelectAddArticle(articleId),
              }),
            ),
            field(h, {
              id: "dictionary-add-word",
              label: "Word",
              value: model.dictAddWord,
              placeholder: "Word",
              onInput: actions.onAddWordInput,
            }),
            field(h, {
              id: "dictionary-add-sense",
              label: "Definition",
              value: model.dictAddSense,
              placeholder: "Definition",
              multiline: true,
              onInput: actions.onAddSenseInput,
            }),
            field(h, {
              id: "dictionary-add-sentence",
              label: "Sentence",
              value: model.dictAddSentence,
              placeholder: "Sentence from the article (optional)",
              multiline: true,
              onInput: actions.onAddSentenceInput,
            }),
            model.dictSaveWordError !== null &&
              problem(h, model.dictSaveWordError),
            filledButton(h, {
              label: model.dictSavingWord ? "Saving…" : "Save word",
              onPress: actions.onSubmitAddWord,
              disabled:
                model.dictSavingWord ||
                model.dictAddWord.trim().length === 0 ||
                model.dictAddSense.trim().length === 0 ||
                model.dictAddArticleId === null,
            }),
          ),
      ],
    });
  }

  return false;
}
