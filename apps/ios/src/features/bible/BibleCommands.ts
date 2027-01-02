import { Effect, Layer, Schedule, Schema } from "effect";
import { Command } from "effect/ui";
import { AccountApi } from "../../account/AccountApi";
import {
  articleSourceHash,
  editionShortName,
  makeRequestKey,
  editionReading,
  MOBILE_EDITIONS,
  parseBibleReference,
  parseEditionVerses,
  parseWebVerses,
} from "./BibleData";
import {
  ArticleHeaderItem,
  BibleArticle,
  BibleMessage,
  BiblePreferences,
  CatalogueEdition,
  ComparisonResult,
  EnglishMeaningResult,
  ExplainWordResult,
  HighlightItem,
  HighlightPage,
  KeepResult,
  KeptPassagePage,
  type KeptVerseEntry,
  OriginalWordsResult,
  StudyAdmission,
  StudyDetail,
  StudyEvidence,
  StudyFindingsPage,
  StudyFollowUp,
  StudyFollowUpSource,
  StudyHistoryItem,
  StudySelection,
  type TranslationOption,
} from "./BibleSchemas";

const WEB_OPTION: TranslationOption = {
  id: 0,
  title: "World English Bible",
  shortName: "WEB",
  language: "en",
};

const POLL_RETRY = {
  times: 5,
  schedule: Schedule.spaced("2500 millis"),
};

const VERSE_LINE_PATTERN = /^\d{1,3}:\d{1,3}\s/;

const MAX_KEPT_PAGES = 20;

interface Page<T> {
  readonly page: ReadonlyArray<T>;
  readonly isDone?: boolean;
  readonly continueCursor?: string;
}

function allPages<T, E, R>(
  load: (cursor: string | null) => Effect.Effect<Page<T>, E, R>,
) {
  return Effect.gen(function* () {
    const items: T[] = [];
    let cursor: string | null = null;
    for (let count = 0; count < MAX_KEPT_PAGES; count++) {
      const result: Page<T> = yield* load(cursor);
      items.push(...result.page);
      if (result.isDone !== false || !result.continueCursor) break;
      cursor = result.continueCursor;
    }
    return items;
  });
}

function loadKeptData(
  api: typeof AccountApi.Service,
  currentArticleId: string | null,
) {
  return Effect.gen(function* () {
    const [keptPassages, highlights, chapterHighlights] = yield* Effect.all([
      allPages((cursor) =>
        api.query(
          "scriptureKeeps:page",
          { paginationOpts: { numItems: 20, cursor } },
          KeptPassagePage,
        ),
      ),
      allPages((cursor) =>
        api.query(
          "highlights:listMine",
          { paginationOpts: { numItems: 50, cursor } },
          HighlightPage,
        ),
      ),
      currentArticleId !== null
        ? api
            .query(
              "highlights:listByArticle",
              { articleId: currentArticleId },
              Schema.Array(HighlightItem),
            )
            .pipe(Effect.orElseSucceed(() => []))
        : Effect.succeed(null),
    ]);

    const verseHighlights = highlights.filter((item) =>
      VERSE_LINE_PATTERN.test(item.text),
    );
    const uniqueArticleIds: string[] = [];
    for (const item of verseHighlights) {
      if (!uniqueArticleIds.includes(item.articleId)) {
        uniqueArticleIds.push(item.articleId);
      }
      if (uniqueArticleIds.length >= 8) break;
    }

    const headers =
      uniqueArticleIds.length > 0
        ? yield* api
            .query(
              "articles:headers",
              { articleIds: uniqueArticleIds },
              Schema.Array(ArticleHeaderItem),
            )
            .pipe(Effect.orElseSucceed(() => []))
        : [];

    const titleByArticle = new Map<string, string>();
    for (const entry of headers) {
      if (entry.article !== null) {
        titleByArticle.set(entry.articleId, entry.article.title);
      }
    }

    const keptVerses: KeptVerseEntry[] = verseHighlights.map((item) => ({
      highlightId: item._id,
      articleId: item.articleId,
      title: titleByArticle.get(item.articleId) ?? "Bible verse",
      text: item.text,
      paragraphIndex: item.paragraphIndex ?? null,
    }));

    return {
      keptPassages,
      keptVerses,
      chapterHighlights,
    };
  });
}

function loadStudyBundleData(api: typeof AccountApi.Service, studyId: string) {
  return Effect.gen(function* () {
    const detail = yield* api.query(
      "scriptureStudy:get",
      { studyId },
      StudyDetail,
    );
    if (detail.publishedRun === null) {
      return {
        detail,
        findings: [],
        followUps: [],
        extraSources: [],
      };
    }
    const runId = detail.publishedRun.runId;
    const [findingsPage, followUps, extraSources] = yield* Effect.all([
      api.query(
        "scriptureStudy:findings",
        { runId, paginationOpts: { numItems: 6, cursor: null } },
        StudyFindingsPage,
      ),
      api
        .query(
          "scriptureStudyFollowUps:list",
          { runId },
          Schema.Array(StudyFollowUp),
        )
        .pipe(Effect.orElseSucceed(() => [])),
      api
        .query(
          "scriptureStudyFollowUps:sources",
          { runId },
          Schema.Array(StudyFollowUpSource),
        )
        .pipe(Effect.orElseSucceed(() => [])),
    ]);
    return {
      detail,
      findings: findingsPage.page,
      followUps,
      extraSources,
    };
  });
}

export class StartAccount extends Command.Service<StartAccount>()(
  "Bible.startAccount",
  {
    success: BibleMessage.cases.Started,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        Effect.map(api.start, (status) => BibleMessage.Started({ status })),
    ),
  );
}

export class LoadSetup extends Command.Service<LoadSetup>()("Bible.loadSetup", {
  success: Schema.Union([
    BibleMessage.cases.SetupLoaded,
    BibleMessage.cases.SetupFailed,
  ]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        Effect.gen(function* () {
          const prefs = yield* api.query(
            "bible:preferences",
            {},
            BiblePreferences,
          );
          if (!prefs.enabled) {
            return BibleMessage.SetupLoaded({
              enabled: false,
              translations: [WEB_OPTION],
              catalogueNotice: null,
              keptPassages: [],
              keptVerses: [],
            });
          }
          const [catalogueOutcome, keptOutcome] = yield* Effect.all([
            api
              .action(
                "actions/bible:catalogue",
                {},
                Schema.Array(CatalogueEdition),
              )
              .pipe(
                Effect.match({
                  onSuccess: (items) => ({
                    items,
                    notice: null,
                  }),
                  onFailure: () => ({
                    items: [],
                    notice:
                      "Extra licensed translations are not available right now. World English Bible is ready.",
                  }),
                }),
              ),
            loadKeptData(api, null).pipe(
              Effect.orElseSucceed(() => ({
                keptPassages: [],
                keptVerses: [],
                chapterHighlights: null,
              })),
            ),
          ]);

          const licensed: TranslationOption[] = catalogueOutcome.items
            .filter((item) => MOBILE_EDITIONS[item.id] !== undefined)
            .sort((a, b) => a.title.localeCompare(b.title))
            .map((item) => ({
              id: item.id,
              title: item.title,
              shortName: editionShortName(item.id, item.title),
              language: item.language,
            }));

          return BibleMessage.SetupLoaded({
            enabled: true,
            translations: [WEB_OPTION, ...licensed],
            catalogueNotice: catalogueOutcome.notice,
            keptPassages: keptOutcome.keptPassages,
            keptVerses: keptOutcome.keptVerses,
          });
        }).pipe(
          Effect.catch((error) =>
            Effect.succeed(
              BibleMessage.SetupFailed({ message: error.message }),
            ),
          ),
        ),
    ),
  );
}

export class EnableBible extends Command.Service<EnableBible>()(
  "Bible.enableBible",
  {
    success: Schema.Union([
      BibleMessage.cases.BibleEnabled,
      BibleMessage.cases.EnableBibleFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) => () =>
        api
          .mutation("bible:setPreferences", { enabled: true }, Schema.Unknown)
          .pipe(
            Effect.match({
              onSuccess: () => BibleMessage.BibleEnabled(),
              onFailure: ({ message }) =>
                BibleMessage.EnableBibleFailed({ message }),
            }),
          ),
    ),
  );
}

export class OpenPassage extends Command.Service<OpenPassage>()(
  "Bible.openPassage",
  {
    args: {
      reference: Schema.String,
      translationId: Schema.Finite,
      translationTitle: Schema.String,
    },
    success: Schema.Union([
      BibleMessage.cases.PassageLoaded,
      BibleMessage.cases.PassageFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          reference,
          translationId,
          translationTitle,
        }: {
          readonly reference: string;
          readonly translationId: number;
          readonly translationTitle: string;
        }) =>
          Effect.gen(function* () {
            const parsed = parseBibleReference(reference);
            if (parsed === null) {
              return BibleMessage.PassageFailed({
                message: "Enter a valid Bible reference, such as John 3.",
              });
            }
            const openArgs =
              translationId === 0
                ? { reference: parsed.reference, translation: "web" }
                : { reference: parsed.reference, versionId: translationId };
            const articleId = yield* api.action(
              "actions/bible:openReading",
              openArgs,
              Schema.String,
            );
            const [article, chapterHighlights, studies] = yield* Effect.all([
              api.query(
                "articles:getById",
                { articleId },
                Schema.NullOr(BibleArticle),
              ),
              api
                .query(
                  "highlights:listByArticle",
                  { articleId },
                  Schema.Array(HighlightItem),
                )
                .pipe(Effect.orElseSucceed(() => [])),
              api
                .query(
                  "scriptureStudy:listByArticle",
                  { articleId },
                  Schema.Array(StudyHistoryItem),
                )
                .pipe(Effect.orElseSucceed(() => [])),
            ]);
            if (article === null) {
              return BibleMessage.PassageFailed({
                message: "Could not load this passage. Try again.",
              });
            }
            const content = article.content ?? "";
            const contentHtml = article.contentHtml ?? "";
            const webVerses = parseWebVerses(content, parsed.bookId);
            const hash = articleSourceHash(content, contentHtml);
            const webCopyright =
              article.bible?.copyright ??
              "World English Bible (WEB). Public domain.";

            if (translationId === 0) {
              return BibleMessage.PassageLoaded({
                passage: {
                  articleId: article._id,
                  reference: article.bible?.reference ?? parsed.reference,
                  bookId: parsed.bookId,
                  bookName: parsed.bookName,
                  chapter: parsed.chapter,
                  translationId: 0,
                  translationTitle: "World English Bible",
                  copyright: webCopyright,
                  sourceHash: hash,
                  verses: webVerses,
                  chapterHighlights,
                  studies,
                  editionProblem: null,
                },
              });
            }

            const comparisonOutcome = yield* api
              .action(
                "actions/bible:readComparison",
                {
                  reference: parsed.reference,
                  versionIds: [translationId],
                },
                ComparisonResult,
              )
              .pipe(
                Effect.match({
                  onSuccess: (result) => ({
                    result,
                    problem: null,
                  }),
                  onFailure: ({ message }) => ({
                    result: null,
                    problem: message,
                  }),
                }),
              );

            const pane = comparisonOutcome.result?.panes[0];
            if (pane === undefined) {
              return BibleMessage.PassageFailed({
                message:
                  comparisonOutcome.problem ??
                  "Could not load this translation. Try again or switch to World English Bible.",
              });
            }

            const editionVerses = parseEditionVerses(
              pane.html,
              parsed.reference,
            );
            const title = pane.title || translationTitle;
            const edition = editionReading(webVerses, editionVerses, title);

            return BibleMessage.PassageLoaded({
              passage: {
                articleId: article._id,
                reference: article.bible?.reference ?? parsed.reference,
                bookId: parsed.bookId,
                bookName: parsed.bookName,
                chapter: parsed.chapter,
                translationId: edition.complete ? translationId : 0,
                translationTitle: edition.complete
                  ? title
                  : "World English Bible",
                copyright: edition.complete ? pane.copyright : webCopyright,
                sourceHash: hash,
                verses: edition.verses,
                chapterHighlights,
                studies,
                editionProblem: edition.problem,
              },
            });
          }).pipe(
            Effect.catch((error) =>
              Effect.succeed(
                BibleMessage.PassageFailed({ message: error.message }),
              ),
            ),
          ),
    ),
  );
}

export class LoadKept extends Command.Service<LoadKept>()("Bible.loadKept", {
  args: { currentArticleId: Schema.NullOr(Schema.String) },
  success: Schema.Union([
    BibleMessage.cases.KeptLoaded,
    BibleMessage.cases.KeptFailed,
  ]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ currentArticleId }: { readonly currentArticleId: string | null }) =>
          loadKeptData(api, currentArticleId).pipe(
            Effect.match({
              onSuccess: (data) =>
                BibleMessage.KeptLoaded({ ...data, currentArticleId }),
              onFailure: ({ message }) => BibleMessage.KeptFailed({ message }),
            }),
          ),
    ),
  );
}

export class KeepVerse extends Command.Service<KeepVerse>()("Bible.keepVerse", {
  args: {
    articleId: Schema.String,
    title: Schema.String,
    text: Schema.String,
    paragraphIndex: Schema.Finite,
  },
  success: Schema.Union([
    BibleMessage.cases.VerseKept,
    BibleMessage.cases.VerseKeepFailed,
  ]),
  mode: "switch",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          articleId,
          title,
          text,
          paragraphIndex,
        }: {
          readonly articleId: string;
          readonly title: string;
          readonly text: string;
          readonly paragraphIndex: number;
        }) =>
          api
            .mutation(
              "highlights:create",
              {
                articleId,
                kind: "highlight",
                text,
                paragraphIndex,
                clientKey: makeRequestKey("verse"),
              },
              Schema.String,
            )
            .pipe(
              Effect.match({
                onSuccess: (highlightId) =>
                  BibleMessage.VerseKept({
                    highlight: {
                      _id: highlightId,
                      articleId,
                      kind: "highlight",
                      text,
                      paragraphIndex,
                      createdAt: Date.now(),
                    },
                    title,
                  }),
                onFailure: ({ message }) =>
                  BibleMessage.VerseKeepFailed({ message }),
              }),
            ),
    ),
  );
}

export class RemoveHighlight extends Command.Service<RemoveHighlight>()(
  "Bible.removeHighlight",
  {
    args: { highlightId: Schema.String },
    success: Schema.Union([
      BibleMessage.cases.HighlightRemoved,
      BibleMessage.cases.HighlightRemoveFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ highlightId }: { readonly highlightId: string }) =>
          api
            .mutation("highlights:remove", { highlightId }, Schema.Unknown)
            .pipe(
              Effect.match({
                onSuccess: () => BibleMessage.HighlightRemoved({ highlightId }),
                onFailure: ({ message }) =>
                  BibleMessage.HighlightRemoveFailed({ message }),
              }),
            ),
    ),
  );
}

export class KeepRelatedPassage extends Command.Service<KeepRelatedPassage>()(
  "Bible.keepRelatedPassage",
  {
    args: {
      runId: Schema.String,
      findingId: Schema.String,
      referenceKey: Schema.String,
    },
    success: Schema.Union([
      BibleMessage.cases.StudyCitationKept,
      BibleMessage.cases.StudyCitationKeepFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          runId,
          findingId,
          referenceKey,
        }: {
          readonly runId: string;
          readonly findingId: string;
          readonly referenceKey: string;
        }) =>
          api
            .mutation(
              "scriptureKeeps:keep",
              { runId, findingId, referenceKey },
              KeepResult,
            )
            .pipe(
              Effect.match({
                onSuccess: () =>
                  BibleMessage.StudyCitationKept({ referenceKey }),
                onFailure: ({ message }) =>
                  BibleMessage.StudyCitationKeepFailed({ message }),
              }),
            ),
    ),
  );
}

export class RemoveKeptPassage extends Command.Service<RemoveKeptPassage>()(
  "Bible.removeKeptPassage",
  {
    args: { keepId: Schema.String },
    success: Schema.Union([
      BibleMessage.cases.KeptPassageRemoved,
      BibleMessage.cases.KeptPassageRemoveFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ keepId }: { readonly keepId: string }) =>
          api
            .mutation("scriptureKeeps:remove", { keepId }, Schema.Unknown)
            .pipe(
              Effect.match({
                onSuccess: () => BibleMessage.KeptPassageRemoved({ keepId }),
                onFailure: ({ message }) =>
                  BibleMessage.KeptPassageRemoveFailed({ message }),
              }),
            ),
    ),
  );
}

export class LoadStudies extends Command.Service<LoadStudies>()(
  "Bible.loadStudies",
  {
    args: { articleId: Schema.String },
    success: Schema.Union([
      BibleMessage.cases.StudiesLoaded,
      BibleMessage.cases.StudiesFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId }: { readonly articleId: string }) =>
          api
            .query(
              "scriptureStudy:listByArticle",
              { articleId },
              Schema.Array(StudyHistoryItem),
            )
            .pipe(
              Effect.match({
                onSuccess: (studies) => BibleMessage.StudiesLoaded({ studies }),
                onFailure: ({ message }) =>
                  BibleMessage.StudiesFailed({ message }),
              }),
            ),
    ),
  );
}

export class StartStudy extends Command.Service<StartStudy>()(
  "Bible.startStudy",
  {
    args: {
      articleId: Schema.String,
      selection: StudySelection,
      sourceHash: Schema.String,
    },
    success: Schema.Union([
      BibleMessage.cases.StudyStarted,
      BibleMessage.cases.StudyStartFailed,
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
          selection,
          sourceHash,
        }: {
          readonly articleId: string;
          readonly selection: StudySelection;
          readonly sourceHash: string;
        }) =>
          api
            .mutation(
              "scriptureStudy:start",
              {
                articleId,
                selection,
                sourceHash,
                requestKey: makeRequestKey("study"),
              },
              StudyAdmission,
            )
            .pipe(
              Effect.match({
                onSuccess: ({ studyId }) =>
                  BibleMessage.StudyStarted({ studyId }),
                onFailure: ({ message }) =>
                  BibleMessage.StudyStartFailed({ message }),
              }),
            ),
    ),
  );
}

export class LoadStudyDetail extends Command.Service<LoadStudyDetail>()(
  "Bible.loadStudyDetail",
  {
    args: { studyId: Schema.String },
    success: Schema.Union([
      BibleMessage.cases.StudyBundleLoaded,
      BibleMessage.cases.StudyBundleFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ studyId }: { readonly studyId: string }) =>
          loadStudyBundleData(api, studyId).pipe(
            Effect.match({
              onSuccess: (bundle) => BibleMessage.StudyBundleLoaded({ bundle }),
              onFailure: ({ message }) =>
                BibleMessage.StudyBundleFailed({ message }),
            }),
          ),
    ),
  );
}

export class PollStudyDetail extends Command.Service<PollStudyDetail>()(
  "Bible.pollStudyDetail",
  {
    args: { studyId: Schema.String },
    success: Schema.Union([
      BibleMessage.cases.StudyBundleLoaded,
      BibleMessage.cases.StudyBundleFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ studyId }: { readonly studyId: string }) =>
          Effect.sleep("2500 millis").pipe(
            Effect.flatMap(() =>
              loadStudyBundleData(api, studyId).pipe(Effect.retry(POLL_RETRY)),
            ),
            Effect.match({
              onSuccess: (bundle) => BibleMessage.StudyBundleLoaded({ bundle }),
              onFailure: ({ message }) =>
                BibleMessage.StudyBundleFailed({ message }),
            }),
          ),
    ),
  );
}

export class RefreshStudy extends Command.Service<RefreshStudy>()(
  "Bible.refreshStudy",
  {
    args: {
      studyId: Schema.String,
      publishedRunId: Schema.NullOr(Schema.String),
    },
    success: Schema.Union([
      BibleMessage.cases.StudyRefreshed,
      BibleMessage.cases.StudyActionFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          studyId,
          publishedRunId,
        }: {
          readonly studyId: string;
          readonly publishedRunId: string | null;
        }) =>
          api
            .mutation(
              "scriptureStudy:refresh",
              {
                studyId,
                ...(publishedRunId !== null ? { publishedRunId } : {}),
                requestKey: makeRequestKey("refresh"),
              },
              StudyAdmission,
            )
            .pipe(
              Effect.match({
                onSuccess: ({ studyId: nextStudyId }) =>
                  BibleMessage.StudyRefreshed({ studyId: nextStudyId }),
                onFailure: ({ message }) =>
                  BibleMessage.StudyActionFailed({ message }),
              }),
            ),
    ),
  );
}

export class CancelStudy extends Command.Service<CancelStudy>()(
  "Bible.cancelStudy",
  {
    args: { studyId: Schema.String, runId: Schema.String },
    success: Schema.Union([
      BibleMessage.cases.StudyCancelled,
      BibleMessage.cases.StudyActionFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          studyId,
          runId,
        }: {
          readonly studyId: string;
          readonly runId: string;
        }) =>
          api
            .mutation(
              "scriptureStudy:cancel",
              { studyId, runId },
              Schema.Unknown,
            )
            .pipe(
              Effect.match({
                onSuccess: () => BibleMessage.StudyCancelled(),
                onFailure: ({ message }) =>
                  BibleMessage.StudyActionFailed({ message }),
              }),
            ),
    ),
  );
}

export class DeleteStudy extends Command.Service<DeleteStudy>()(
  "Bible.deleteStudy",
  {
    args: { studyId: Schema.String },
    success: Schema.Union([
      BibleMessage.cases.StudyDeleted,
      BibleMessage.cases.StudyActionFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ studyId }: { readonly studyId: string }) =>
          api
            .mutation("scriptureStudy:remove", { studyId }, Schema.Unknown)
            .pipe(
              Effect.match({
                onSuccess: () => BibleMessage.StudyDeleted({ studyId }),
                onFailure: ({ message }) =>
                  BibleMessage.StudyActionFailed({ message }),
              }),
            ),
    ),
  );
}

export class LoadEvidence extends Command.Service<LoadEvidence>()(
  "Bible.loadEvidence",
  {
    args: { runId: Schema.String, evidenceId: Schema.String },
    success: Schema.Union([
      BibleMessage.cases.EvidenceLoaded,
      BibleMessage.cases.EvidenceFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          runId,
          evidenceId,
        }: {
          readonly runId: string;
          readonly evidenceId: string;
        }) =>
          api
            .query(
              "scriptureStudy:evidence",
              { runId, evidenceId },
              Schema.NullOr(StudyEvidence),
            )
            .pipe(
              Effect.match({
                onSuccess: (evidence) =>
                  BibleMessage.EvidenceLoaded({ evidence }),
                onFailure: ({ message }) =>
                  BibleMessage.EvidenceFailed({ message }),
              }),
            ),
    ),
  );
}

export class AskFollowUp extends Command.Service<AskFollowUp>()(
  "Bible.askFollowUp",
  {
    args: { runId: Schema.String, question: Schema.String },
    success: Schema.Union([
      BibleMessage.cases.FollowUpAsked,
      BibleMessage.cases.FollowUpFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          runId,
          question,
        }: {
          readonly runId: string;
          readonly question: string;
        }) =>
          api
            .mutation(
              "scriptureStudyFollowUps:ask",
              {
                runId,
                requestKey: makeRequestKey("followup"),
                question,
              },
              Schema.String,
            )
            .pipe(
              Effect.match({
                onSuccess: () => BibleMessage.FollowUpAsked(),
                onFailure: ({ message }) =>
                  BibleMessage.FollowUpFailed({ message }),
              }),
            ),
    ),
  );
}

export class CancelFollowUp extends Command.Service<CancelFollowUp>()(
  "Bible.cancelFollowUp",
  {
    args: { id: Schema.String },
    success: Schema.Union([
      BibleMessage.cases.FollowUpCancelled,
      BibleMessage.cases.FollowUpFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ id }: { readonly id: string }) =>
          api
            .mutation("scriptureStudyFollowUps:cancel", { id }, Schema.Unknown)
            .pipe(
              Effect.match({
                onSuccess: () => BibleMessage.FollowUpCancelled(),
                onFailure: ({ message }) =>
                  BibleMessage.FollowUpFailed({ message }),
              }),
            ),
    ),
  );
}

export class PollFollowUps extends Command.Service<PollFollowUps>()(
  "Bible.pollFollowUps",
  {
    args: { runId: Schema.String, delayMs: Schema.Finite },
    success: Schema.Union([
      BibleMessage.cases.FollowUpsPolled,
      BibleMessage.cases.FollowUpFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          runId,
          delayMs,
        }: {
          readonly runId: string;
          readonly delayMs: number;
        }) =>
          (delayMs > 0 ? Effect.sleep(`${delayMs} millis`) : Effect.void).pipe(
            Effect.flatMap(() =>
              Effect.all([
                api.query(
                  "scriptureStudyFollowUps:list",
                  { runId },
                  Schema.Array(StudyFollowUp),
                ),
                api
                  .query(
                    "scriptureStudyFollowUps:sources",
                    { runId },
                    Schema.Array(StudyFollowUpSource),
                  )
                  .pipe(Effect.orElseSucceed(() => [])),
              ]).pipe(Effect.retry(POLL_RETRY)),
            ),
            Effect.match({
              onSuccess: ([followUps, extraSources]) =>
                BibleMessage.FollowUpsPolled({ followUps, extraSources }),
              onFailure: ({ message }) =>
                BibleMessage.FollowUpFailed({ message }),
            }),
          ),
    ),
  );
}

export class DefineWord extends Command.Service<DefineWord>()(
  "Bible.defineWord",
  {
    args: { word: Schema.String },
    success: Schema.Union([
      BibleMessage.cases.WordDefined,
      BibleMessage.cases.WordDefineFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ word }: { readonly word: string }) =>
          api
            .action(
              "actions/bible:defineEnglishWord",
              { word },
              EnglishMeaningResult,
            )
            .pipe(
              Effect.match({
                onSuccess: (result) => BibleMessage.WordDefined({ result }),
                onFailure: ({ message }) =>
                  BibleMessage.WordDefineFailed({ message }),
              }),
            ),
    ),
  );
}

export class LoadOriginalWords extends Command.Service<LoadOriginalWords>()(
  "Bible.loadOriginalWords",
  {
    args: { reference: Schema.String },
    success: Schema.Union([
      BibleMessage.cases.OriginalWordsLoaded,
      BibleMessage.cases.OriginalWordsFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ reference }: { readonly reference: string }) =>
          api
            .action(
              "actions/bible:originalWords",
              { reference },
              OriginalWordsResult,
            )
            .pipe(
              Effect.match({
                onSuccess: (result) =>
                  BibleMessage.OriginalWordsLoaded({ result }),
                onFailure: ({ message }) =>
                  BibleMessage.OriginalWordsFailed({ message }),
              }),
            ),
    ),
  );
}

export class ExplainOriginalWord extends Command.Service<ExplainOriginalWord>()(
  "Bible.explainOriginalWord",
  {
    args: { reference: Schema.String, wordIndex: Schema.Finite },
    success: Schema.Union([
      BibleMessage.cases.WordExplained,
      BibleMessage.cases.WordExplainFailed,
    ]),
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({
          reference,
          wordIndex,
        }: {
          readonly reference: string;
          readonly wordIndex: number;
        }) =>
          api
            .action(
              "actions/bible:explainOriginalWord",
              { reference, wordIndex },
              ExplainWordResult,
            )
            .pipe(
              Effect.match({
                onSuccess: (result) => BibleMessage.WordExplained({ result }),
                onFailure: ({ message }) =>
                  BibleMessage.WordExplainFailed({ message }),
              }),
            ),
    ),
  );
}

export const BibleCommandsLayer = Layer.mergeAll(
  StartAccount.layer,
  LoadSetup.layer,
  EnableBible.layer,
  OpenPassage.layer,
  LoadKept.layer,
  KeepVerse.layer,
  RemoveHighlight.layer,
  KeepRelatedPassage.layer,
  RemoveKeptPassage.layer,
  LoadStudies.layer,
  StartStudy.layer,
  LoadStudyDetail.layer,
  PollStudyDetail.layer,
  RefreshStudy.layer,
  CancelStudy.layer,
  DeleteStudy.layer,
  LoadEvidence.layer,
  AskFollowUp.layer,
  CancelFollowUp.layer,
  PollFollowUps.layer,
  DefineWord.layer,
  LoadOriginalWords.layer,
  ExplainOriginalWord.layer,
);
