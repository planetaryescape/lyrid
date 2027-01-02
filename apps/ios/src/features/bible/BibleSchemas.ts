import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { AccountStatus } from "../../account/AccountApi";

export const BibleTab = Schema.Literals([
  "browse",
  "books",
  "read",
  "kept",
  "study",
  "words",
]);
export type BibleTab = typeof BibleTab.Type;

export const Testament = Schema.Literals(["old", "new"]);
export type Testament = typeof Testament.Type;

export const BiblePreferences = Schema.Struct({
  enabled: Schema.Boolean,
  translation: Schema.String,
  scope: Schema.String,
});
export type BiblePreferences = typeof BiblePreferences.Type;

export const CatalogueEdition = Schema.Struct({
  id: Schema.Finite,
  title: Schema.String,
  language: Schema.String,
});
export type CatalogueEdition = typeof CatalogueEdition.Type;

export const TranslationOption = Schema.Struct({
  id: Schema.Finite,
  title: Schema.String,
  shortName: Schema.String,
  language: Schema.String,
});
export type TranslationOption = typeof TranslationOption.Type;

export const ArticleBible = Schema.Struct({
  reference: Schema.String,
  translation: Schema.String,
  copyright: Schema.String,
  displayVersionId: Schema.optionalKey(Schema.Finite),
  displayVersionName: Schema.optionalKey(Schema.String),
});

export const BibleArticle = Schema.Struct({
  _id: Schema.String,
  title: Schema.String,
  content: Schema.optionalKey(Schema.String),
  contentHtml: Schema.optionalKey(Schema.String),
  bible: Schema.optionalKey(ArticleBible),
});
export type BibleArticle = typeof BibleArticle.Type;

export const ComparisonPane = Schema.Struct({
  id: Schema.Finite,
  title: Schema.String,
  abbreviation: Schema.String,
  language: Schema.String,
  reference: Schema.String,
  html: Schema.String,
  copyright: Schema.String,
});

export const ComparisonResult = Schema.Struct({
  reference: Schema.String,
  panes: Schema.Array(ComparisonPane),
  token: Schema.String,
});
export type ComparisonResult = typeof ComparisonResult.Type;

export const VerseItem = Schema.Struct({
  id: Schema.String,
  verseId: Schema.String,
  chapter: Schema.Finite,
  verse: Schema.Finite,
  label: Schema.String,
  text: Schema.String,
  webText: Schema.optionalKey(Schema.String),
  heading: Schema.NullOr(Schema.String),
  notes: Schema.Array(Schema.String),
  paragraphIndex: Schema.Finite,
});
export type VerseItem = typeof VerseItem.Type;

export const HighlightItem = Schema.Struct({
  _id: Schema.String,
  articleId: Schema.String,
  kind: Schema.String,
  text: Schema.String,
  paragraphIndex: Schema.optionalKey(Schema.Finite),
  createdAt: Schema.Finite,
});
export type HighlightItem = typeof HighlightItem.Type;

export const HighlightPage = Schema.Struct({
  page: Schema.Array(HighlightItem),
});

export const ArticleHeaderItem = Schema.Struct({
  articleId: Schema.String,
  article: Schema.NullOr(Schema.Struct({ title: Schema.String })),
});

export const KeptVerseEntry = Schema.Struct({
  highlightId: Schema.String,
  articleId: Schema.String,
  title: Schema.String,
  text: Schema.String,
  paragraphIndex: Schema.NullOr(Schema.Finite),
});
export type KeptVerseEntry = typeof KeptVerseEntry.Type;

export const KeepOrigin = Schema.Struct({
  sourceReference: Schema.String,
  reason: Schema.String,
  sourceArticleId: Schema.NullOr(Schema.String),
});

export const KeptPassage = Schema.Struct({
  _id: Schema.String,
  referenceKey: Schema.String,
  reference: Schema.String,
  estimatedReadMinutes: Schema.Finite,
  origins: Schema.Array(KeepOrigin),
});
export type KeptPassage = typeof KeptPassage.Type;

export const KeptPassagePage = Schema.Struct({
  page: Schema.Array(KeptPassage),
});

export const KeepResult = Schema.Struct({
  keepId: Schema.String,
  kept: Schema.Boolean,
});

export const StudySelection = Schema.Struct({
  referenceKey: Schema.String,
  startVerseId: Schema.String,
  endVerseId: Schema.String,
  versificationId: Schema.String,
});
export type StudySelection = typeof StudySelection.Type;

export const StudyHistoryItem = Schema.Struct({
  studyId: Schema.String,
  selection: StudySelection,
  activeRunId: Schema.NullOr(Schema.String),
  publishedRunId: Schema.NullOr(Schema.String),
  updatedAt: Schema.Finite,
});
export type StudyHistoryItem = typeof StudyHistoryItem.Type;

export const StudyAdmission = Schema.Struct({
  studyId: Schema.String,
  runId: Schema.String,
  admission: Schema.String,
});

export const CitedParagraph = Schema.Struct({
  text: Schema.String,
  evidenceIds: Schema.Array(Schema.String),
});

export const StudyTeaching = Schema.Struct({
  title: Schema.String,
  centralReading: CitedParagraph,
  context: CitedParagraph,
  application: Schema.Struct({
    principle: CitedParagraph,
    today: Schema.NullOr(Schema.String),
    boundary: CitedParagraph,
    derivedFromFindingIds: Schema.Array(Schema.String),
  }),
});
export type StudyTeaching = typeof StudyTeaching.Type;

export const StudySourceMeta = Schema.Struct({
  evidenceId: Schema.String,
  title: Schema.String,
  referenceKey: Schema.String,
});
export type StudySourceMeta = typeof StudySourceMeta.Type;

export const StudyCoverage = Schema.Struct({
  lens: Schema.String,
  status: Schema.String,
  reason: Schema.String,
});

export const StudyRunMeta = Schema.Struct({
  runId: Schema.String,
  status: Schema.String,
  errorCode: Schema.NullOr(Schema.String),
  outcome: Schema.NullOr(Schema.String),
  coverage: Schema.Array(StudyCoverage),
  teaching: Schema.NullOr(StudyTeaching),
  sources: Schema.Array(StudySourceMeta),
});
export type StudyRunMeta = typeof StudyRunMeta.Type;

export const StudyDetail = Schema.Struct({
  studyId: Schema.String,
  articleId: Schema.String,
  selection: StudySelection,
  sourceHash: Schema.String,
  activeRun: Schema.NullOr(StudyRunMeta),
  publishedRun: Schema.NullOr(StudyRunMeta),
});
export type StudyDetail = typeof StudyDetail.Type;

export const StudyRelatedPassage = Schema.Struct({
  evidenceId: Schema.String,
  referenceKey: Schema.String,
  relation: Schema.String,
  explanation: Schema.String,
});

export const StudyInterpretation = Schema.Struct({
  position: Schema.String,
  evidenceIds: Schema.Array(Schema.String),
  limitations: Schema.Array(Schema.String),
});

export const StudyFinding = Schema.Struct({
  findingId: Schema.String,
  heading: Schema.optionalKey(Schema.String),
  lens: Schema.String,
  anchor: Schema.Struct({
    verseId: Schema.String,
    referenceKey: Schema.String,
    quote: Schema.String,
  }),
  observation: Schema.String,
  consequence: Schema.String,
  interpretations: Schema.Array(StudyInterpretation),
  evidenceIds: Schema.Array(Schema.String),
  limitations: Schema.Array(Schema.String),
  relatedPassages: Schema.Array(StudyRelatedPassage),
});
export type StudyFinding = typeof StudyFinding.Type;

export const StudyFindingsPage = Schema.Struct({
  page: Schema.Array(StudyFinding),
});

export const StudyEvidence = Schema.Struct({
  evidenceId: Schema.String,
  source: Schema.Struct({
    id: Schema.String,
    title: Schema.String,
    rights: Schema.String,
    attribution: Schema.String,
  }),
  locator: Schema.String,
  referenceKey: Schema.String,
  excerpt: Schema.String,
  limitations: Schema.Array(Schema.String),
});
export type StudyEvidence = typeof StudyEvidence.Type;

export const StudyFollowUpAnswer = Schema.Struct({
  answer: Schema.String,
  evidenceCoverage: Schema.String,
  evidenceIds: Schema.Array(Schema.String),
});

export const StudyFollowUp = Schema.Struct({
  id: Schema.String,
  question: Schema.String,
  status: Schema.String,
  answer: Schema.NullOr(StudyFollowUpAnswer),
});
export type StudyFollowUp = typeof StudyFollowUp.Type;

export const StudyFollowUpSource = Schema.Struct({
  evidenceId: Schema.String,
  source: Schema.Struct({ title: Schema.String }),
  locator: Schema.String,
  referenceKey: Schema.String,
});
export type StudyFollowUpSource = typeof StudyFollowUpSource.Type;

export const EnglishEntry = Schema.Struct({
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
});

export const EnglishMeaningResult = Schema.Struct({
  word: Schema.String,
  entries: Schema.Array(EnglishEntry),
});
export type EnglishMeaningResult = typeof EnglishMeaningResult.Type;

export const OriginalWord = Schema.Struct({
  surface: Schema.String,
  lemma: Schema.String,
  strongs: Schema.Array(Schema.String),
  morphology: Schema.Array(Schema.String),
});
export type OriginalWord = typeof OriginalWord.Type;

export const StrongsEntry = Schema.Struct({
  id: Schema.String,
  lemma: Schema.String,
  transliteration: Schema.String,
  definition: Schema.String,
});

export const ContextVerse = Schema.Struct({
  id: Schema.String,
  text: Schema.String,
});

export const OccurrenceGroup = Schema.Struct({
  id: Schema.String,
  references: Schema.Array(Schema.String),
  examples: Schema.Array(ContextVerse),
});

export const WordSource = Schema.Struct({
  title: Schema.String,
  license: Schema.String,
  attribution: Schema.String,
});

export const OriginalWordsResult = Schema.Struct({
  reference: Schema.String,
  originalId: Schema.String,
  language: Schema.String,
  edition: Schema.String,
  words: Schema.Array(OriginalWord),
  entries: Schema.Array(StrongsEntry),
  context: Schema.Array(ContextVerse),
  occurrences: Schema.Array(OccurrenceGroup),
  notices: Schema.Array(Schema.String),
  sources: Schema.Array(WordSource),
});
export type OriginalWordsResult = typeof OriginalWordsResult.Type;

export const ExplainWordResult = Schema.Struct({
  explanation: Schema.String,
  reference: Schema.String,
  wordIndex: Schema.Finite,
});
export type ExplainWordResult = typeof ExplainWordResult.Type;

export const LoadedPassage = Schema.Struct({
  articleId: Schema.String,
  reference: Schema.String,
  bookId: Schema.String,
  bookName: Schema.String,
  chapter: Schema.Finite,
  translationId: Schema.Finite,
  translationTitle: Schema.String,
  copyright: Schema.String,
  sourceHash: Schema.String,
  verses: Schema.Array(VerseItem),
  chapterHighlights: Schema.Array(HighlightItem),
  studies: Schema.Array(StudyHistoryItem),
  editionProblem: Schema.NullOr(Schema.String),
});
export type LoadedPassage = typeof LoadedPassage.Type;

export const LoadedStudyBundle = Schema.Struct({
  detail: StudyDetail,
  findings: Schema.Array(StudyFinding),
  followUps: Schema.Array(StudyFollowUp),
  extraSources: Schema.Array(StudyFollowUpSource),
});
export type LoadedStudyBundle = typeof LoadedStudyBundle.Type;

export const BibleModel = Schema.Struct({
  status: Schema.NullOr(AccountStatus),
  tab: BibleTab,
  setupLoading: Schema.Boolean,
  setupProblem: Schema.NullOr(Schema.String),
  bibleEnabled: Schema.Boolean,
  enablingBible: Schema.Boolean,
  translations: Schema.Array(TranslationOption),
  catalogueNotice: Schema.NullOr(Schema.String),
  selectedTranslationId: Schema.Finite,
  selectedLanguage: Schema.String,
  editionQuery: Schema.String,
  askedReference: Schema.Boolean,
  openingEditionId: Schema.NullOr(Schema.Finite),
  testament: Testament,
  bookQuery: Schema.String,
  selectedBookId: Schema.String,
  referenceInput: Schema.String,
  referenceProblem: Schema.NullOr(Schema.String),
  readingLoading: Schema.Boolean,
  readingProblem: Schema.NullOr(Schema.String),
  lastRequestedRef: Schema.NullOr(Schema.String),
  passage: Schema.NullOr(LoadedPassage),
  selectedVerseId: Schema.NullOr(Schema.String),
  keepingVerseId: Schema.NullOr(Schema.String),
  keepProblem: Schema.NullOr(Schema.String),
  keptLoading: Schema.Boolean,
  keptProblem: Schema.NullOr(Schema.String),
  keptPassages: Schema.Array(KeptPassage),
  keptVerses: Schema.Array(KeptVerseEntry),
  removingKeepId: Schema.NullOr(Schema.String),
  removingHighlightId: Schema.NullOr(Schema.String),
  studyStartIndex: Schema.Finite,
  studyEndIndex: Schema.Finite,
  studyListLoading: Schema.Boolean,
  studyListProblem: Schema.NullOr(Schema.String),
  studyStarting: Schema.Boolean,
  studyStartProblem: Schema.NullOr(Schema.String),
  activeStudyId: Schema.NullOr(Schema.String),
  studyLoading: Schema.Boolean,
  studyProblem: Schema.NullOr(Schema.String),
  studyBusy: Schema.Boolean,
  studyBundle: Schema.NullOr(LoadedStudyBundle),
  selectedEvidenceId: Schema.NullOr(Schema.String),
  evidenceLoading: Schema.Boolean,
  evidenceProblem: Schema.NullOr(Schema.String),
  loadedEvidence: Schema.NullOr(StudyEvidence),
  keepingCitationKey: Schema.NullOr(Schema.String),
  keptCitationKeys: Schema.Array(Schema.String),
  followUpInput: Schema.String,
  followUpStudyId: Schema.NullOr(Schema.String),
  followUpSending: Schema.Boolean,
  followUpProblem: Schema.NullOr(Schema.String),
  cancellingFollowUpId: Schema.NullOr(Schema.String),
  wordInput: Schema.String,
  wordLoading: Schema.Boolean,
  wordProblem: Schema.NullOr(Schema.String),
  wordResult: Schema.NullOr(EnglishMeaningResult),
  originalRefInput: Schema.String,
  originalLoading: Schema.Boolean,
  originalProblem: Schema.NullOr(Schema.String),
  originalResult: Schema.NullOr(OriginalWordsResult),
  selectedOriginalIndex: Schema.NullOr(Schema.Finite),
  explainLoading: Schema.Boolean,
  explainProblem: Schema.NullOr(Schema.String),
  explainResult: Schema.NullOr(ExplainWordResult),
});
export type BibleModel = typeof BibleModel.Type;

export const BibleMessage = UiSchema.TaggedEnum({
  Back: {},
  OpenSignIn: {},
  OpenServer: {},
  OpenSettings: {},
  OpenStudyHelp: {},
  RetryStart: {},
  Started: { status: AccountStatus },
  SetupLoaded: {
    enabled: Schema.Boolean,
    translations: Schema.Array(TranslationOption),
    catalogueNotice: Schema.NullOr(Schema.String),
    keptPassages: Schema.Array(KeptPassage),
    keptVerses: Schema.Array(KeptVerseEntry),
  },
  SetupFailed: { message: Schema.String },
  EnableBible: {},
  BibleEnabled: {},
  EnableBibleFailed: { message: Schema.String },
  SelectTab: { tab: BibleTab },
  MenuChosen: { item: Schema.String },
  SelectLanguage: { language: Schema.String },
  EditionQueryChanged: { value: Schema.String },
  SelectTranslation: { translationId: Schema.Finite },
  OpenEdition: { translationId: Schema.Finite },
  SelectTestament: { testament: Testament },
  BookQueryChanged: { value: Schema.String },
  SelectBook: { bookId: Schema.String },
  ReferenceInputChanged: { value: Schema.String },
  OpenChapter: { reference: Schema.String },
  PassageLoaded: { passage: LoadedPassage },
  PassageFailed: { message: Schema.String },
  RetryPassage: {},
  SwitchToWeb: {},
  PreviousChapter: {},
  NextChapter: {},
  ToggleVerse: { verseId: Schema.String },
  KeepSelectedVerse: { verse: VerseItem },
  VerseKept: { highlight: HighlightItem, title: Schema.String },
  VerseKeepFailed: { message: Schema.String },
  AskRemoveHighlight: { highlightId: Schema.String, label: Schema.String },
  ConfirmRemoveHighlight: {
    highlightId: Schema.String,
    confirmed: Schema.Boolean,
  },
  HighlightRemoved: { highlightId: Schema.String },
  HighlightRemoveFailed: { message: Schema.String },
  RefreshKept: {},
  KeptLoaded: {
    currentArticleId: Schema.NullOr(Schema.String),
    keptPassages: Schema.Array(KeptPassage),
    keptVerses: Schema.Array(KeptVerseEntry),
    chapterHighlights: Schema.NullOr(Schema.Array(HighlightItem)),
  },
  KeptFailed: { message: Schema.String },
  AskRemoveKeptPassage: { keepId: Schema.String, reference: Schema.String },
  ConfirmRemoveKeptPassage: {
    keepId: Schema.String,
    confirmed: Schema.Boolean,
  },
  KeptPassageRemoved: { keepId: Schema.String },
  KeptPassageRemoveFailed: { message: Schema.String },
  OpenKeptPassage: { reference: Schema.String },
  OpenStudyFromVerse: { verseIndex: Schema.Finite },
  SetStudyStart: { index: Schema.Finite },
  SetStudyEnd: { index: Schema.Finite },
  StartNewStudy: {},
  StudyStarted: { studyId: Schema.String },
  StudyStartFailed: { message: Schema.String },
  RefreshStudies: {},
  StudiesLoaded: { studies: Schema.Array(StudyHistoryItem) },
  StudiesFailed: { message: Schema.String },
  OpenStudy: { studyId: Schema.String },
  StudyBundleLoaded: { bundle: LoadedStudyBundle },
  StudyBundleFailed: { message: Schema.String },
  RetryStudyDetail: {},
  RefreshActiveStudy: {},
  StudyRefreshed: { studyId: Schema.String },
  StudyActionFailed: { message: Schema.String },
  CancelActiveStudy: {},
  StudyCancelled: {},
  AskDeleteStudy: { studyId: Schema.String },
  ConfirmDeleteStudy: { studyId: Schema.String, confirmed: Schema.Boolean },
  StudyDeleted: { studyId: Schema.String },
  OpenEvidence: { evidenceId: Schema.String },
  CloseEvidence: {},
  EvidenceLoaded: { evidence: Schema.NullOr(StudyEvidence) },
  EvidenceFailed: { message: Schema.String },
  KeepStudyCitation: {
    runId: Schema.String,
    findingId: Schema.String,
    referenceKey: Schema.String,
  },
  StudyCitationKept: { referenceKey: Schema.String },
  StudyCitationKeepFailed: { message: Schema.String },
  FollowUpInputChanged: { value: Schema.String },
  SubmitFollowUp: {},
  FollowUpAsked: {},
  FollowUpFailed: { message: Schema.String },
  CancelFollowUp: { id: Schema.String },
  FollowUpCancelled: {},
  FollowUpsPolled: {
    followUps: Schema.Array(StudyFollowUp),
    extraSources: Schema.Array(StudyFollowUpSource),
  },
  OpenWordStudyFromVerse: { reference: Schema.String, word: Schema.String },
  WordInputChanged: { value: Schema.String },
  DefineWord: { word: Schema.String },
  WordDefined: { result: EnglishMeaningResult },
  WordDefineFailed: { message: Schema.String },
  OriginalRefChanged: { value: Schema.String },
  LoadOriginalWords: { reference: Schema.String },
  OriginalWordsLoaded: { result: OriginalWordsResult },
  OriginalWordsFailed: { message: Schema.String },
  SelectOriginalWord: { index: Schema.Finite },
  ExplainSelectedWord: {},
  WordExplained: { result: ExplainWordResult },
  WordExplainFailed: { message: Schema.String },
});
export type BibleMessage = typeof BibleMessage.Type;
