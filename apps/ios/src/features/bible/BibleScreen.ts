import { Native } from "@effect/ui-native";
import { Alert } from "@effect/ui-native/kit";
import { Result, Schema } from "effect";
import { Command, Component, Router } from "effect/ui";
import { AppRoute } from "../../app/Routes";
import {
  AskFollowUp,
  BibleCommandsLayer,
  CancelFollowUp,
  CancelStudy,
  DefineWord,
  DeleteStudy,
  EnableBible,
  ExplainOriginalWord,
  KeepRelatedPassage,
  KeepVerse,
  LoadEvidence,
  LoadKept,
  LoadOriginalWords,
  LoadSetup,
  LoadStudies,
  LoadStudyDetail,
  OpenPassage,
  PollFollowUps,
  PollStudyDetail,
  RefreshStudy,
  RemoveHighlight,
  RemoveKeptPassage,
  StartAccount,
  StartStudy,
} from "./BibleCommands";
import {
  adjacentChapters,
  BIBLE_BOOKS,
  findBookById,
  parseBibleReference,
  STUDY_VERSE_LIMIT,
} from "./BibleData";
import { BibleMessage, BibleModel, type StudySelection } from "./BibleSchemas";
import { renderBibleView } from "./BibleViews";

function initialModel(): BibleModel {
  return {
    status: null,
    tab: "browse",
    setupLoading: false,
    setupProblem: null,
    bibleEnabled: false,
    enablingBible: false,
    translations: [
      {
        id: 0,
        title: "World English Bible",
        shortName: "WEB",
        language: "en",
      },
    ],
    catalogueNotice: null,
    selectedTranslationId: 0,
    selectedLanguage: "",
    editionQuery: "",
    askedReference: false,
    openingEditionId: null,
    testament: "new",
    bookQuery: "",
    selectedBookId: "JHN",
    referenceInput: "",
    referenceProblem: null,
    readingLoading: false,
    readingProblem: null,
    lastRequestedRef: null,
    passage: null,
    selectedVerseId: null,
    keepingVerseId: null,
    keepProblem: null,
    keptLoading: false,
    keptProblem: null,
    keptPassages: [],
    keptVerses: [],
    removingKeepId: null,
    removingHighlightId: null,
    studyStartIndex: 0,
    studyEndIndex: 0,
    studyListLoading: false,
    studyListProblem: null,
    studyStarting: false,
    studyStartProblem: null,
    activeStudyId: null,
    studyLoading: false,
    studyProblem: null,
    studyBusy: false,
    studyBundle: null,
    selectedEvidenceId: null,
    evidenceLoading: false,
    evidenceProblem: null,
    loadedEvidence: null,
    keepingCitationKey: null,
    keptCitationKeys: [],
    followUpInput: "",
    followUpStudyId: null,
    followUpSending: false,
    followUpProblem: null,
    cancellingFollowUpId: null,
    wordInput: "",
    wordLoading: false,
    wordProblem: null,
    wordResult: null,
    originalRefInput: "",
    originalLoading: false,
    originalProblem: null,
    originalResult: null,
    selectedOriginalIndex: null,
    explainLoading: false,
    explainProblem: null,
    explainResult: null,
  };
}

function translationTitleFor(model: BibleModel, translationId: number): string {
  const match = model.translations.find((item) => item.id === translationId);
  return match !== undefined ? match.title : "World English Bible";
}

function buildSelection(model: BibleModel): StudySelection | null {
  const passage = model.passage;
  if (passage === null || passage.verses.length === 0) return null;
  const maxIndex = passage.verses.length - 1;
  const startIdx = Math.min(model.studyStartIndex, maxIndex);
  const endIdx = Math.min(
    Math.max(model.studyEndIndex, startIdx),
    Math.min(maxIndex, startIdx + STUDY_VERSE_LIMIT - 1),
  );
  const first = passage.verses[startIdx];
  const last = passage.verses[endIdx];
  if (first === undefined || last === undefined) return null;
  const referenceKey =
    first.verseId === last.verseId
      ? first.verseId
      : `${first.verseId}-${last.verseId}`;
  return {
    referenceKey,
    startVerseId: first.verseId,
    endVerseId: last.verseId,
    versificationId: "web",
  };
}

const CLOSED_STUDY = {
  activeStudyId: null,
  studyLoading: false,
  studyProblem: null,
  studyBusy: false,
  studyBundle: null,
  selectedEvidenceId: null,
  evidenceLoading: false,
  evidenceProblem: null,
  loadedEvidence: null,
  followUpSending: false,
  followUpProblem: null,
  cancellingFollowUpId: null,
};

const STUDY_REPLIES = [
  Command.interrupt(LoadStudyDetail),
  Command.interrupt(PollStudyDetail),
  Command.interrupt(PollFollowUps),
  Command.interrupt(AskFollowUp),
  Command.interrupt(CancelFollowUp),
  Command.interrupt(LoadEvidence),
];

const draftFor = (model: BibleModel, studyId: string | null) =>
  model.followUpSending || model.followUpStudyId !== studyId
    ? ""
    : model.followUpInput;

const BibleView = Native.component({
  name: "BibleView",
  props: Schema.Struct({ canGoBack: Schema.Boolean }),
  model: BibleModel,
  message: BibleMessage,
  restore: false,
}).make({
  init: ($) => $.set(initialModel()).run(StartAccount.make({})),
  update: {
    Back: ($) => {
      if ($.model.tab === "study" && $.model.activeStudyId !== null) {
        const next = $.evolve({
          ...CLOSED_STUDY,
          followUpInput: draftFor($.model, $.model.activeStudyId),
        }).run(...STUDY_REPLIES);
        if ($.model.passage === null) return next;
        return next
          .evolve({ studyListLoading: true, studyListProblem: null })
          .run(LoadStudies.make({ articleId: $.model.passage.articleId }));
      }
      if ($.model.tab !== "browse") {
        return $.evolve({ tab: "browse", readingProblem: null });
      }
      return $.run(Router.Back.make().pipe(Command.asNoop));
    },
    OpenSignIn: ($) =>
      $.run(Router.push(AppRoute, AppRoute.SignIn()).pipe(Command.asNoop)),
    OpenServer: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Server()).pipe(Command.asNoop)),
    OpenSettings: ($) =>
      $.run(Router.push(AppRoute, AppRoute.Settings()).pipe(Command.asNoop)),
    RetryStart: ($) =>
      $.evolve({
        status: null,
        setupLoading: false,
        setupProblem: null,
      }).run(StartAccount.make({})),
    Started: ($, { status }) =>
      status === "signed_in"
        ? $.evolve({
            status,
            setupLoading: true,
            setupProblem: null,
          }).run(LoadSetup.make({}))
        : $.evolve({ status, setupLoading: false }),
    SetupLoaded: (
      $,
      { enabled, translations, catalogueNotice, keptPassages, keptVerses },
    ) => {
      const stillValid = translations.some(
        (item) => item.id === $.model.selectedTranslationId,
      );
      return $.evolve({
        setupLoading: false,
        setupProblem: null,
        bibleEnabled: enabled,
        enablingBible: false,
        translations,
        catalogueNotice,
        selectedTranslationId: stillValid ? $.model.selectedTranslationId : 0,
        keptPassages,
        keptVerses,
      });
    },
    SetupFailed: ($, { message }) =>
      $.evolve({
        setupLoading: false,
        setupProblem: message,
        enablingBible: false,
      }),
    EnableBible: ($) => {
      if ($.model.enablingBible) return $;
      return $.evolve({ enablingBible: true, setupProblem: null }).run(
        EnableBible.make({}),
      );
    },
    BibleEnabled: ($) =>
      $.evolve({
        enablingBible: false,
        setupLoading: true,
        setupProblem: null,
      }).run(LoadSetup.make({})),
    EnableBibleFailed: ($, { message }) =>
      $.evolve({ enablingBible: false, setupProblem: message }),
    SelectTab: ($, { tab }) => {
      const next = $.evolve({ tab });
      if (tab === "kept" && !$.model.keptLoading) {
        return next.evolve({ keptLoading: true, keptProblem: null }).run(
          LoadKept.make({
            currentArticleId: $.model.passage?.articleId ?? null,
          }),
        );
      }
      if (
        tab === "study" &&
        $.model.passage !== null &&
        $.model.activeStudyId === null &&
        !$.model.studyListLoading
      ) {
        return next
          .evolve({ studyListLoading: true, studyListProblem: null })
          .run(LoadStudies.make({ articleId: $.model.passage.articleId }));
      }
      return next;
    },
    MenuChosen: ($, { item }) => {
      if (
        item === "browse" ||
        item === "books" ||
        item === "read" ||
        item === "kept" ||
        item === "study" ||
        item === "words"
      ) {
        const next = $.evolve({ tab: item });
        if (item === "kept" && !$.model.keptLoading) {
          return next.evolve({ keptLoading: true, keptProblem: null }).run(
            LoadKept.make({
              currentArticleId: $.model.passage?.articleId ?? null,
            }),
          );
        }
        if (
          item === "study" &&
          $.model.passage !== null &&
          $.model.activeStudyId === null &&
          !$.model.studyListLoading
        ) {
          return next
            .evolve({ studyListLoading: true, studyListProblem: null })
            .run(LoadStudies.make({ articleId: $.model.passage.articleId }));
        }
        return next;
      }
      if (item === "prev-chapter") {
        if ($.model.passage === null || $.model.readingLoading) return $;
        const { previous } = adjacentChapters($.model.passage.reference);
        if (previous === null) return $;
        return $.evolve({
          readingLoading: true,
          readingProblem: null,
          lastRequestedRef: previous,
          selectedVerseId: null,
          keepProblem: null,
        }).run(
          OpenPassage.make({
            reference: previous,
            translationId: $.model.selectedTranslationId,
            translationTitle: translationTitleFor(
              $.model,
              $.model.selectedTranslationId,
            ),
          }),
        );
      }
      if (item === "next-chapter") {
        if ($.model.passage === null || $.model.readingLoading) return $;
        const { next } = adjacentChapters($.model.passage.reference);
        if (next === null) return $;
        return $.evolve({
          readingLoading: true,
          readingProblem: null,
          lastRequestedRef: next,
          selectedVerseId: null,
          keepProblem: null,
        }).run(
          OpenPassage.make({
            reference: next,
            translationId: $.model.selectedTranslationId,
            translationTitle: translationTitleFor(
              $.model,
              $.model.selectedTranslationId,
            ),
          }),
        );
      }
      if (item === "refresh-kept") {
        if ($.model.keptLoading) return $;
        return $.evolve({ keptLoading: true, keptProblem: null }).run(
          LoadKept.make({
            currentArticleId: $.model.passage?.articleId ?? null,
          }),
        );
      }
      if (item === "refresh-studies") {
        if ($.model.passage === null || $.model.studyListLoading) return $;
        return $.evolve({
          studyListLoading: true,
          studyListProblem: null,
        }).run(LoadStudies.make({ articleId: $.model.passage.articleId }));
      }
      if (item.startsWith("edition-")) {
        const translationId = Number(item.slice("edition-".length));
        if (!Number.isFinite(translationId) || $.model.readingLoading) return $;
        if ($.model.passage === null) {
          return $.evolve({ selectedTranslationId: translationId });
        }
        return $.evolve({
          selectedTranslationId: translationId,
          readingLoading: true,
          readingProblem: null,
          lastRequestedRef: $.model.passage.reference,
          selectedVerseId: null,
          keepProblem: null,
        }).run(
          OpenPassage.make({
            reference: $.model.passage.reference,
            translationId,
            translationTitle: translationTitleFor($.model, translationId),
          }),
        );
      }
      return $;
    },
    SelectLanguage: ($, { language }) =>
      $.evolve({ selectedLanguage: language }),
    EditionQueryChanged: ($, { value }) => $.evolve({ editionQuery: value }),
    SelectTranslation: ($, { translationId }) =>
      $.evolve({ selectedTranslationId: translationId }),
    OpenEdition: ($, { translationId }) => {
      if ($.model.readingLoading) return $;
      if ($.model.referenceInput.trim().length === 0) {
        return $.evolve({ askedReference: true, referenceProblem: null });
      }
      const parsed = parseBibleReference($.model.referenceInput);
      if (parsed === null) {
        return $.evolve({
          askedReference: false,
          referenceProblem:
            "Check your passage and connection, or choose another edition.",
        });
      }
      return $.evolve({
        selectedTranslationId: translationId,
        openingEditionId: translationId,
        askedReference: false,
        referenceProblem: null,
        readingLoading: true,
        readingProblem: null,
        lastRequestedRef: parsed.reference,
        selectedVerseId: null,
        keepProblem: null,
      }).run(
        OpenPassage.make({
          reference: parsed.reference,
          translationId,
          translationTitle: translationTitleFor($.model, translationId),
        }),
      );
    },
    SelectTestament: ($, { testament }) => {
      const first = BIBLE_BOOKS.find((book) => book.testament === testament);
      return $.evolve({
        testament,
        selectedBookId:
          findBookById($.model.selectedBookId)?.testament === testament
            ? $.model.selectedBookId
            : (first?.id ?? $.model.selectedBookId),
      });
    },
    BookQueryChanged: ($, { value }) => $.evolve({ bookQuery: value }),
    SelectBook: ($, { bookId }) => $.evolve({ selectedBookId: bookId }),
    ReferenceInputChanged: ($, { value }) =>
      $.evolve({
        referenceInput: value,
        referenceProblem: null,
        askedReference: false,
      }),
    OpenChapter: ($, { reference }) => {
      if ($.model.readingLoading) return $;
      return $.evolve({
        tab: "read",
        readingLoading: true,
        readingProblem: null,
        lastRequestedRef: reference,
        selectedVerseId: null,
        keepProblem: null,
      }).run(
        OpenPassage.make({
          reference,
          translationId: $.model.selectedTranslationId,
          translationTitle: translationTitleFor(
            $.model,
            $.model.selectedTranslationId,
          ),
        }),
      );
    },
    PassageLoaded: ($, { passage }) => {
      const defaultEnd =
        passage.verses.length > 0 ? Math.min(passage.verses.length - 1, 7) : 0;
      const firstVerse = passage.verses[0];
      const defaultOriginalRef =
        firstVerse !== undefined
          ? `${passage.bookName} ${firstVerse.label}`
          : $.model.originalRefInput;
      return $.evolve({
        ...CLOSED_STUDY,
        followUpInput: draftFor($.model, $.model.activeStudyId),
        studyStarting: false,
        studyListLoading: false,
        tab: $.model.tab === "browse" ? "read" : $.model.tab,
        openingEditionId: null,
        readingLoading: false,
        readingProblem: null,
        passage,
        selectedBookId: passage.bookId,
        selectedVerseId: null,
        studyStartIndex: 0,
        studyEndIndex: defaultEnd,
        studyStartProblem: null,
        studyListProblem: null,
        originalRefInput:
          $.model.originalRefInput.trim().length === 0
            ? defaultOriginalRef
            : $.model.originalRefInput,
      }).run(
        Command.interrupt(StartStudy),
        Command.interrupt(LoadStudies),
        ...STUDY_REPLIES,
      );
    },
    PassageFailed: ($, { message }) =>
      $.evolve({
        openingEditionId: null,
        readingLoading: false,
        readingProblem: message,
      }),
    RetryPassage: ($) => {
      const ref = $.model.lastRequestedRef ?? $.model.passage?.reference;
      if (ref === undefined || ref === null || $.model.readingLoading) return $;
      return $.evolve({
        readingLoading: true,
        readingProblem: null,
      }).run(
        OpenPassage.make({
          reference: ref,
          translationId: $.model.selectedTranslationId,
          translationTitle: translationTitleFor(
            $.model,
            $.model.selectedTranslationId,
          ),
        }),
      );
    },
    SwitchToWeb: ($) => {
      const ref = $.model.lastRequestedRef ?? $.model.passage?.reference;
      if (ref === undefined || ref === null || $.model.readingLoading) return $;
      return $.evolve({
        selectedTranslationId: 0,
        readingLoading: true,
        readingProblem: null,
      }).run(
        OpenPassage.make({
          reference: ref,
          translationId: 0,
          translationTitle: "World English Bible",
        }),
      );
    },
    PreviousChapter: ($) => {
      if ($.model.passage === null || $.model.readingLoading) return $;
      const { previous } = adjacentChapters($.model.passage.reference);
      if (previous === null) return $;
      return $.evolve({
        readingLoading: true,
        readingProblem: null,
        lastRequestedRef: previous,
        selectedVerseId: null,
        keepProblem: null,
      }).run(
        OpenPassage.make({
          reference: previous,
          translationId: $.model.selectedTranslationId,
          translationTitle: translationTitleFor(
            $.model,
            $.model.selectedTranslationId,
          ),
        }),
      );
    },
    NextChapter: ($) => {
      if ($.model.passage === null || $.model.readingLoading) return $;
      const { next } = adjacentChapters($.model.passage.reference);
      if (next === null) return $;
      return $.evolve({
        readingLoading: true,
        readingProblem: null,
        lastRequestedRef: next,
        selectedVerseId: null,
        keepProblem: null,
      }).run(
        OpenPassage.make({
          reference: next,
          translationId: $.model.selectedTranslationId,
          translationTitle: translationTitleFor(
            $.model,
            $.model.selectedTranslationId,
          ),
        }),
      );
    },
    ToggleVerse: ($, { verseId }) =>
      $.evolve({
        selectedVerseId: $.model.selectedVerseId === verseId ? null : verseId,
        keepProblem: null,
      }),
    KeepSelectedVerse: ($, { verse }) => {
      if ($.model.passage === null || $.model.keepingVerseId !== null) return $;
      return $.evolve({
        keepingVerseId: verse.verseId,
        keepProblem: null,
      }).run(
        KeepVerse.make({
          articleId: $.model.passage.articleId,
          title: $.model.passage.reference,
          text: `${verse.label} ${verse.webText ?? verse.text}`,
          paragraphIndex: verse.paragraphIndex,
        }),
      );
    },
    VerseKept: ($, { highlight, title }) => {
      const passage = $.model.passage;
      const nextPassage =
        passage !== null && passage.articleId === highlight.articleId
          ? {
              ...passage,
              chapterHighlights: [
                highlight,
                ...passage.chapterHighlights.filter(
                  (item) => item._id !== highlight._id,
                ),
              ],
            }
          : passage;
      const nextKeptVerses = [
        {
          highlightId: highlight._id,
          articleId: highlight.articleId,
          title,
          text: highlight.text,
          paragraphIndex: highlight.paragraphIndex ?? null,
        },
        ...$.model.keptVerses.filter(
          (item) => item.highlightId !== highlight._id,
        ),
      ];
      return $.evolve({
        keepingVerseId: null,
        keepProblem: null,
        passage: nextPassage,
        keptVerses: nextKeptVerses,
      });
    },
    VerseKeepFailed: ($, { message }) =>
      $.evolve({ keepingVerseId: null, keepProblem: message }),
    AskRemoveHighlight: ($, { highlightId, label }) => {
      if ($.model.removingHighlightId !== null) return $;
      return $.run(
        Alert.Alert.make({
          title: "Remove kept verse?",
          message: label,
          buttons: [
            { id: "cancel", text: "Cancel", style: "cancel" },
            { id: "remove", text: "Remove", style: "destructive" },
          ],
        }).pipe(
          Command.map((pressed) =>
            BibleMessage.ConfirmRemoveHighlight({
              highlightId,
              confirmed: Result.getOrUndefined(pressed) === "remove",
            }),
          ),
        ),
      );
    },
    ConfirmRemoveHighlight: ($, { highlightId, confirmed }) => {
      if (!confirmed || $.model.removingHighlightId !== null) return $;
      return $.evolve({
        removingHighlightId: highlightId,
        keepProblem: null,
        keptProblem: null,
      }).run(RemoveHighlight.make({ highlightId }));
    },
    HighlightRemoved: ($, { highlightId }) => {
      const passage = $.model.passage;
      const nextPassage =
        passage !== null
          ? {
              ...passage,
              chapterHighlights: passage.chapterHighlights.filter(
                (item) => item._id !== highlightId,
              ),
            }
          : null;
      return $.evolve({
        removingHighlightId: null,
        passage: nextPassage,
        keptVerses: $.model.keptVerses.filter(
          (item) => item.highlightId !== highlightId,
        ),
      });
    },
    HighlightRemoveFailed: ($, { message }) =>
      $.evolve({
        removingHighlightId: null,
        keepProblem: message,
        keptProblem: message,
      }),
    RefreshKept: ($) => {
      if ($.model.keptLoading) return $;
      return $.evolve({ keptLoading: true, keptProblem: null }).run(
        LoadKept.make({
          currentArticleId: $.model.passage?.articleId ?? null,
        }),
      );
    },
    KeptLoaded: (
      $,
      { currentArticleId, keptPassages, keptVerses, chapterHighlights },
    ) => {
      const passage = $.model.passage;
      const nextPassage =
        passage !== null &&
        passage.articleId === currentArticleId &&
        chapterHighlights !== null
          ? { ...passage, chapterHighlights }
          : passage;
      return $.evolve({
        keptLoading: false,
        keptProblem: null,
        keptPassages,
        keptVerses,
        passage: nextPassage,
      });
    },
    KeptFailed: ($, { message }) =>
      $.evolve({ keptLoading: false, keptProblem: message }),
    AskRemoveKeptPassage: ($, { keepId, reference }) => {
      if ($.model.removingKeepId !== null) return $;
      return $.run(
        Alert.Alert.make({
          title: "Remove kept passage?",
          message: reference,
          buttons: [
            { id: "cancel", text: "Cancel", style: "cancel" },
            { id: "remove", text: "Remove", style: "destructive" },
          ],
        }).pipe(
          Command.map((pressed) =>
            BibleMessage.ConfirmRemoveKeptPassage({
              keepId,
              confirmed: Result.getOrUndefined(pressed) === "remove",
            }),
          ),
        ),
      );
    },
    ConfirmRemoveKeptPassage: ($, { keepId, confirmed }) => {
      if (!confirmed || $.model.removingKeepId !== null) return $;
      return $.evolve({
        removingKeepId: keepId,
        keptProblem: null,
      }).run(RemoveKeptPassage.make({ keepId }));
    },
    KeptPassageRemoved: ($, { keepId }) =>
      $.evolve({
        removingKeepId: null,
        keptPassages: $.model.keptPassages.filter(
          (item) => item._id !== keepId,
        ),
      }),
    KeptPassageRemoveFailed: ($, { message }) =>
      $.evolve({ removingKeepId: null, keptProblem: message }),
    OpenKeptPassage: ($, { reference }) => {
      if ($.model.readingLoading) return $;
      return $.evolve({
        tab: "read",
        readingLoading: true,
        readingProblem: null,
        lastRequestedRef: reference,
        selectedVerseId: null,
        keepProblem: null,
      }).run(
        OpenPassage.make({
          reference,
          translationId: $.model.selectedTranslationId,
          translationTitle: translationTitleFor(
            $.model,
            $.model.selectedTranslationId,
          ),
        }),
      );
    },
    OpenStudyFromVerse: ($, { verseIndex }) => {
      const maxIndex =
        $.model.passage !== null
          ? Math.max(0, $.model.passage.verses.length - 1)
          : 0;
      const start = Math.min(verseIndex, maxIndex);
      const end = Math.min(maxIndex, start + 4);
      const next = $.evolve({
        ...CLOSED_STUDY,
        followUpInput: draftFor($.model, $.model.activeStudyId),
        tab: "study",
        studyStartIndex: start,
        studyEndIndex: end,
        studyStartProblem: null,
      }).run(...STUDY_REPLIES);
      if ($.model.passage === null) return next;
      return next
        .evolve({ studyListLoading: true, studyListProblem: null })
        .run(LoadStudies.make({ articleId: $.model.passage.articleId }));
    },
    SetStudyStart: ($, { index }) => {
      const end =
        $.model.studyEndIndex < index
          ? index
          : Math.min($.model.studyEndIndex, index + STUDY_VERSE_LIMIT - 1);
      return $.evolve({
        studyStartIndex: index,
        studyEndIndex: end,
        studyStartProblem: null,
      });
    },
    SetStudyEnd: ($, { index }) =>
      $.evolve({
        studyEndIndex: Math.max($.model.studyStartIndex, index),
        studyStartProblem: null,
      }),
    StartNewStudy: ($) => {
      if ($.model.studyStarting || $.model.passage === null) return $;
      const selection = buildSelection($.model);
      if (selection === null) {
        return $.evolve({
          studyStartProblem: "Choose at least one verse to study.",
        });
      }
      return $.evolve({
        studyStarting: true,
        studyStartProblem: null,
      }).run(
        StartStudy.make({
          articleId: $.model.passage.articleId,
          selection,
          sourceHash: $.model.passage.sourceHash,
        }),
      );
    },
    StudyStarted: ($, { studyId }) => {
      return $.evolve({
        ...CLOSED_STUDY,
        followUpInput: draftFor($.model, studyId),
        studyStarting: false,
        studyStartProblem: null,
        activeStudyId: studyId,
        studyLoading: true,
      }).run(...STUDY_REPLIES, LoadStudyDetail.make({ studyId }));
    },
    StudyStartFailed: ($, { message }) =>
      $.evolve({ studyStarting: false, studyStartProblem: message }),
    RefreshStudies: ($) => {
      if ($.model.passage === null || $.model.studyListLoading) return $;
      return $.evolve({
        studyListLoading: true,
        studyListProblem: null,
      }).run(LoadStudies.make({ articleId: $.model.passage.articleId }));
    },
    StudiesLoaded: ($, { studies }) => {
      const passage = $.model.passage;
      return $.evolve({
        studyListLoading: false,
        studyListProblem: null,
        passage: passage !== null ? { ...passage, studies } : null,
      });
    },
    StudiesFailed: ($, { message }) =>
      $.evolve({ studyListLoading: false, studyListProblem: message }),
    OpenStudy: ($, { studyId }) => {
      return $.evolve({
        ...CLOSED_STUDY,
        followUpInput: draftFor($.model, studyId),
        activeStudyId: studyId,
        studyLoading: true,
      }).run(...STUDY_REPLIES, LoadStudyDetail.make({ studyId }));
    },
    StudyBundleLoaded: ($, { bundle }) => {
      if ($.model.activeStudyId !== bundle.detail.studyId) return $;
      const activeRun = bundle.detail.activeRun;
      const studyRunning =
        activeRun !== null &&
        (activeRun.status === "queued" || activeRun.status === "running");
      const followUpRunning = bundle.followUps.some(
        (item) => item.status === "queued" || item.status === "running",
      );
      const next = $.evolve({
        studyLoading: false,
        studyProblem: null,
        studyBusy: false,
        studyBundle: bundle,
      });
      if (studyRunning) {
        return next.run(
          PollStudyDetail.make({ studyId: bundle.detail.studyId }),
        );
      }
      if (followUpRunning && bundle.detail.publishedRun !== null) {
        return next.run(
          PollFollowUps.make({
            runId: bundle.detail.publishedRun.runId,
            delayMs: 2500,
          }),
        );
      }
      return next;
    },
    StudyBundleFailed: ($, { message }) =>
      $.evolve({
        studyLoading: false,
        studyBusy: false,
        studyProblem: message,
      }),
    RetryStudyDetail: ($) => {
      if ($.model.activeStudyId === null || $.model.studyLoading) return $;
      return $.evolve({ studyLoading: true, studyProblem: null }).run(
        LoadStudyDetail.make({ studyId: $.model.activeStudyId }),
      );
    },
    RefreshActiveStudy: ($) => {
      const bundle = $.model.studyBundle;
      if (bundle === null || $.model.studyBusy) return $;
      return $.evolve({ studyBusy: true, studyProblem: null }).run(
        RefreshStudy.make({
          studyId: bundle.detail.studyId,
          publishedRunId: bundle.detail.publishedRun?.runId ?? null,
        }),
      );
    },
    StudyRefreshed: ($, { studyId }) =>
      $.model.activeStudyId === studyId
        ? $.evolve({ studyBusy: false, studyProblem: null }).run(
            LoadStudyDetail.make({ studyId }),
          )
        : $,
    StudyActionFailed: ($, { message }) =>
      $.evolve({ studyBusy: false, studyProblem: message }),
    CancelActiveStudy: ($) => {
      const bundle = $.model.studyBundle;
      const activeRun = bundle !== null ? bundle.detail.activeRun : null;
      if (bundle === null || activeRun === null || $.model.studyBusy) return $;
      return $.evolve({ studyBusy: true, studyProblem: null })
        .run(Command.interrupt(PollStudyDetail))
        .run(
          CancelStudy.make({
            studyId: bundle.detail.studyId,
            runId: activeRun.runId,
          }),
        );
    },
    StudyCancelled: ($) => {
      const studyId = $.model.activeStudyId;
      if (studyId === null) return $.evolve({ studyBusy: false });
      return $.evolve({ studyBusy: false }).run(
        LoadStudyDetail.make({ studyId }),
      );
    },
    AskDeleteStudy: ($, { studyId }) => {
      if ($.model.studyBusy) return $;
      return $.run(
        Alert.Alert.make({
          title: "Delete this study?",
          message: "Your notes and marks stay.",
          buttons: [
            { id: "cancel", text: "Cancel", style: "cancel" },
            { id: "delete", text: "Delete", style: "destructive" },
          ],
        }).pipe(
          Command.map((pressed) =>
            BibleMessage.ConfirmDeleteStudy({
              studyId,
              confirmed: Result.getOrUndefined(pressed) === "delete",
            }),
          ),
        ),
      );
    },
    ConfirmDeleteStudy: ($, { studyId, confirmed }) => {
      if (!confirmed || $.model.studyBusy) return $;
      return $.evolve({ studyBusy: true, studyProblem: null })
        .run(Command.interrupt(PollStudyDetail))
        .run(Command.interrupt(PollFollowUps))
        .run(DeleteStudy.make({ studyId }));
    },
    StudyDeleted: ($, { studyId }) => {
      const passage = $.model.passage;
      const next = $.evolve({
        studyBusy: false,
        passage:
          passage !== null
            ? {
                ...passage,
                studies: passage.studies.filter(
                  (item) => item.studyId !== studyId,
                ),
              }
            : null,
      });
      return $.model.activeStudyId === studyId
        ? next.evolve(CLOSED_STUDY)
        : next;
    },
    OpenEvidence: ($, { evidenceId }) => {
      const runId = $.model.studyBundle?.detail.publishedRun?.runId;
      if (runId === undefined) return $;
      return $.evolve({
        selectedEvidenceId: evidenceId,
        evidenceLoading: true,
        evidenceProblem: null,
        loadedEvidence: null,
      }).run(LoadEvidence.make({ runId, evidenceId }));
    },
    CloseEvidence: ($) =>
      $.evolve({
        selectedEvidenceId: null,
        evidenceLoading: false,
        evidenceProblem: null,
        loadedEvidence: null,
      }),
    EvidenceLoaded: ($, { evidence }) =>
      $.evolve({
        evidenceLoading: false,
        evidenceProblem:
          evidence === null ? "Source excerpt could not be found." : null,
        loadedEvidence: evidence,
      }),
    EvidenceFailed: ($, { message }) =>
      $.evolve({ evidenceLoading: false, evidenceProblem: message }),
    KeepStudyCitation: ($, { runId, findingId, referenceKey }) => {
      if ($.model.keepingCitationKey !== null) return $;
      return $.evolve({
        keepingCitationKey: referenceKey,
        studyProblem: null,
      }).run(KeepRelatedPassage.make({ runId, findingId, referenceKey }));
    },
    StudyCitationKept: ($, { referenceKey }) =>
      $.evolve({
        keepingCitationKey: null,
        keptCitationKeys: $.model.keptCitationKeys.includes(referenceKey)
          ? $.model.keptCitationKeys
          : [...$.model.keptCitationKeys, referenceKey],
      }).run(
        LoadKept.make({
          currentArticleId: $.model.passage?.articleId ?? null,
        }),
      ),
    StudyCitationKeepFailed: ($, { message }) =>
      $.evolve({ keepingCitationKey: null, studyProblem: message }),
    FollowUpInputChanged: ($, { value }) =>
      $.evolve({
        followUpInput: value,
        followUpStudyId: $.model.activeStudyId,
        followUpProblem: null,
      }),
    SubmitFollowUp: ($) => {
      const runId = $.model.studyBundle?.detail.publishedRun?.runId;
      const question = $.model.followUpInput.trim();
      if (
        runId === undefined ||
        question.length === 0 ||
        $.model.followUpSending
      ) {
        return $;
      }
      return $.evolve({
        followUpSending: true,
        followUpProblem: null,
      }).run(AskFollowUp.make({ runId, question }));
    },
    FollowUpAsked: ($) => {
      const runId = $.model.studyBundle?.detail.publishedRun?.runId;
      const next = $.evolve({
        followUpSending: false,
        followUpInput: "",
        followUpProblem: null,
      });
      if (runId === undefined) return next;
      return next.run(PollFollowUps.make({ runId, delayMs: 0 }));
    },
    FollowUpFailed: ($, { message }) =>
      $.evolve({
        followUpSending: false,
        cancellingFollowUpId: null,
        followUpProblem: message,
      }),
    CancelFollowUp: ($, { id }) => {
      if ($.model.cancellingFollowUpId !== null) return $;
      return $.evolve({
        cancellingFollowUpId: id,
        followUpProblem: null,
      })
        .run(Command.interrupt(PollFollowUps))
        .run(CancelFollowUp.make({ id }));
    },
    FollowUpCancelled: ($) => {
      const runId = $.model.studyBundle?.detail.publishedRun?.runId;
      const next = $.evolve({ cancellingFollowUpId: null });
      if (runId === undefined) return next;
      return next.run(PollFollowUps.make({ runId, delayMs: 0 }));
    },
    FollowUpsPolled: ($, { followUps, extraSources }) => {
      const bundle = $.model.studyBundle;
      if (bundle === null) return $;
      const updatedBundle = { ...bundle, followUps, extraSources };
      const stillRunning = followUps.some(
        (item) => item.status === "queued" || item.status === "running",
      );
      const next = $.evolve({
        studyBundle: updatedBundle,
        followUpProblem: null,
      });
      if (stillRunning && bundle.detail.publishedRun !== null) {
        return next.run(
          PollFollowUps.make({
            runId: bundle.detail.publishedRun.runId,
            delayMs: 2500,
          }),
        );
      }
      return next;
    },
    OpenWordStudyFromVerse: ($, { reference, word }) => {
      const cleanWord = word.trim();
      const base = $.evolve({
        tab: "words",
        originalRefInput: reference,
        originalLoading: true,
        originalProblem: null,
        originalResult: null,
        selectedOriginalIndex: null,
        explainLoading: false,
        explainProblem: null,
        explainResult: null,
        wordInput: cleanWord,
        wordProblem: null,
        wordResult: null,
        wordLoading: cleanWord.length > 0,
      }).run(LoadOriginalWords.make({ reference }));
      return cleanWord.length > 0
        ? base.run(DefineWord.make({ word: cleanWord }))
        : base;
    },
    WordInputChanged: ($, { value }) =>
      $.evolve({ wordInput: value, wordProblem: null }),
    DefineWord: ($, { word }) => {
      const clean = word.trim();
      if (clean.length === 0 || $.model.wordLoading) return $;
      return $.evolve({
        wordInput: clean,
        wordLoading: true,
        wordProblem: null,
      }).run(DefineWord.make({ word: clean }));
    },
    WordDefined: ($, { result }) =>
      $.evolve({ wordLoading: false, wordProblem: null, wordResult: result }),
    WordDefineFailed: ($, { message }) =>
      $.evolve({ wordLoading: false, wordProblem: message }),
    OriginalRefChanged: ($, { value }) =>
      $.evolve({ originalRefInput: value, originalProblem: null }),
    LoadOriginalWords: ($, { reference }) => {
      const clean = reference.trim();
      if (clean.length === 0 || $.model.originalLoading) return $;
      return $.evolve({
        originalRefInput: clean,
        originalLoading: true,
        originalProblem: null,
        selectedOriginalIndex: null,
        explainLoading: false,
        explainProblem: null,
        explainResult: null,
      }).run(LoadOriginalWords.make({ reference: clean }));
    },
    OriginalWordsLoaded: ($, { result }) =>
      $.evolve({
        originalLoading: false,
        originalProblem: null,
        originalResult: result,
        selectedOriginalIndex: result.words.length > 0 ? 0 : null,
      }),
    OriginalWordsFailed: ($, { message }) =>
      $.evolve({ originalLoading: false, originalProblem: message }),
    SelectOriginalWord: ($, { index }) =>
      $.evolve({
        selectedOriginalIndex: index,
        explainProblem: null,
      }),
    ExplainSelectedWord: ($) => {
      const original = $.model.originalResult;
      const index = $.model.selectedOriginalIndex;
      if (original === null || index === null || $.model.explainLoading) {
        return $;
      }
      return $.evolve({
        explainLoading: true,
        explainProblem: null,
      }).run(
        ExplainOriginalWord.make({
          reference: original.reference,
          wordIndex: index,
        }),
      );
    },
    WordExplained: ($, { result }) =>
      $.evolve({
        explainLoading: false,
        explainProblem: null,
        explainResult: result,
      }),
    WordExplainFailed: ($, { message }) =>
      $.evolve({ explainLoading: false, explainProblem: message }),
  },
  view: (h, model) => renderBibleView(h, h.props.canGoBack, model),
});

export const BibleScreen = Component.provide(BibleView, BibleCommandsLayer);
