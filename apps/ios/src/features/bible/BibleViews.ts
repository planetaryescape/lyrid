import type { Native } from "@effect/ui-native";
import { Pressable, Segmented } from "@effect/ui-native/kit";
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
  adjacentChapters,
  BIBLE_BOOKS,
  coverageLabel,
  findBookById,
  lensLabel,
  parseBibleReference,
  parseReferenceFromKey,
  relationLabel,
  STARTER_PASSAGES,
  STUDY_VERSE_LIMIT,
  wordsFromVerseText,
} from "./BibleData";
import {
  BibleMessage,
  type BibleModel,
  type BibleTab,
  type HighlightItem,
  type LoadedPassage,
  type LoadedStudyBundle,
  type StudyFinding,
  type VerseItem,
} from "./BibleSchemas";

const TABS: ReadonlyArray<BibleTab> = [
  "browse",
  "read",
  "kept",
  "study",
  "words",
];

const TAB_LABELS: ReadonlyArray<string> = [
  "Browse",
  "Read",
  "Kept",
  "Study",
  "Words",
];

function chip<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly label: string;
    readonly selected?: boolean;
    readonly disabled?: boolean;
    readonly onPress: M;
  },
) {
  return Pressable(h, {
    props: {
      disabled: options.disabled === true,
      pressedStyle: { opacity: 0.7 },
    },
    onPress: options.onPress,
  })
    .key(options.id)
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", options.label)
    .style({
      paddingVertical: 8,
      paddingHorizontal: 12,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: options.selected === true ? colors.ink : colors.line,
      backgroundColor: options.selected === true ? colors.ink : colors.paper,
    })
    .children(
      h.text
        .style({
          color: options.selected === true ? colors.paper : colors.ink,
          fontSize: 15,
          fontWeight: options.selected === true ? "600" : "400",
        })
        .children(options.label),
    );
}

function card<M>(h: Native.H<M>, key: string) {
  return h.view.key(key).style({
    padding: 14,
    gap: 10,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 10,
  });
}

function highlightForVerse(
  highlights: ReadonlyArray<HighlightItem>,
  verse: VerseItem,
): HighlightItem | undefined {
  return highlights.find(
    (item) =>
      item.paragraphIndex === verse.paragraphIndex ||
      item.text.startsWith(`${verse.label} `),
  );
}

function renderBrowse(h: Native.H<BibleMessage>, model: BibleModel) {
  const editionNeedle = model.editionQuery.trim().toLowerCase();
  const visibleTranslations = model.translations.filter(
    (item) =>
      editionNeedle.length === 0 ||
      item.title.toLowerCase().includes(editionNeedle) ||
      item.shortName.toLowerCase().includes(editionNeedle) ||
      item.language.toLowerCase().includes(editionNeedle),
  );

  const bookNeedle = model.bookQuery.trim().toLowerCase();
  const visibleBooks = BIBLE_BOOKS.filter((book) => {
    if (bookNeedle.length > 0) {
      return (
        book.name.toLowerCase().includes(bookNeedle) ||
        book.id.toLowerCase().includes(bookNeedle)
      );
    }
    return book.testament === model.testament;
  });

  const fallbackBook = {
    id: "GEN",
    name: "Genesis",
    chapters: 50,
    testament: "old",
  };
  const selectedBook =
    findBookById(model.selectedBookId) ?? BIBLE_BOOKS[0] ?? fallbackBook;
  const chapterNumbers: number[] = [];
  for (let chapter = 1; chapter <= selectedBook.chapters; chapter++) {
    chapterNumbers.push(chapter);
  }

  const parsedQuick = parseBibleReference(model.referenceInput);

  return h.view.style({ gap: 20 }).children(
    h.view.style({ gap: 10 }).children(
      section(h, "Translation"),
      model.catalogueNotice !== null && caption(h, model.catalogueNotice),
      model.translations.length > 4 &&
        h.input
          .prop("value", model.editionQuery)
          .prop("placeholder", "Filter translations")
          .prop("autoCorrect", false)
          .style(inputStyle)
          .on("input", ({ value }) =>
            BibleMessage.EditionQueryChanged({ value }),
          ),
      visibleTranslations.length === 0 &&
        caption(h, "No translations match your filter."),
      h.view.style({ flexDirection: "row", flexWrap: "wrap", gap: 8 }).children(
        ...visibleTranslations.map((item) =>
          chip(h, {
            id: `translation-${item.id}`,
            label:
              item.id === 0
                ? `${item.shortName} (${item.title})`
                : `${item.shortName} (${item.language})`,
            selected: model.selectedTranslationId === item.id,
            disabled: model.readingLoading,
            onPress: BibleMessage.SelectTranslation({
              translationId: item.id,
            }),
          }),
        ),
      ),
      model.passage !== null &&
        button(
          h,
          `Open ${model.passage.reference} in selected translation`,
          BibleMessage.OpenChapter({ reference: model.passage.reference }),
          { disabled: model.readingLoading },
        ),
    ),

    h.view.style({ gap: 10 }).children(
      section(h, "Go to a passage"),
      h.input
        .prop("value", model.referenceInput)
        .prop("placeholder", "For example John 3 or Romans 8:1-17")
        .prop("autoCorrect", false)
        .prop("returnKeyType", "go")
        .prop("editable", !model.readingLoading)
        .style(inputStyle)
        .on("input", ({ value }) =>
          BibleMessage.ReferenceInputChanged({ value }),
        )
        .on("submit", () => BibleMessage.SubmitReference()),
      model.referenceProblem !== null && alert(h, model.referenceProblem),
      button(
        h,
        openLabel(model.readingLoading, parsedQuick?.reference),
        BibleMessage.SubmitReference(),
        { primary: true, disabled: model.readingLoading },
      ),
    ),

    h.view.style({ gap: 10 }).children(
      section(h, "Quick start"),
      h.view.style({ flexDirection: "row", flexWrap: "wrap", gap: 8 }).children(
        ...STARTER_PASSAGES.map((item) =>
          chip(h, {
            id: `starter-${item.reference}`,
            label: `${item.reference} (${item.minutes} min)`,
            disabled: model.readingLoading,
            onPress: BibleMessage.OpenChapter({ reference: item.reference }),
          }),
        ),
      ),
    ),

    h.view.style({ gap: 12 }).children(
      section(h, "Book and chapter"),
      Segmented(h, {
        props: {
          segments: ["Old Testament", "New Testament"],
          selected: model.testament === "old" ? 0 : 1,
        },
        onChange: ({ index }) =>
          BibleMessage.SelectTestament({
            testament: index === 0 ? "old" : "new",
          }),
      }),
      h.input
        .prop("value", model.bookQuery)
        .prop("placeholder", "Filter books")
        .prop("autoCorrect", false)
        .style(inputStyle)
        .on("input", ({ value }) => BibleMessage.BookQueryChanged({ value })),
      visibleBooks.length === 0 && caption(h, "No books match your filter."),
      h.view.style({ flexDirection: "row", flexWrap: "wrap", gap: 8 }).children(
        ...visibleBooks.map((book) =>
          chip(h, {
            id: `book-${book.id}`,
            label: book.name,
            selected: book.id === selectedBook.id,
            onPress: BibleMessage.SelectBook({ bookId: book.id }),
          }),
        ),
      ),
      section(h, `${selectedBook.name} chapters`),
      h.view.style({ flexDirection: "row", flexWrap: "wrap", gap: 8 }).children(
        ...chapterNumbers.map((chapter) =>
          chip(h, {
            id: `chapter-${selectedBook.id}-${chapter}`,
            label: String(chapter),
            selected:
              model.passage !== null &&
              model.passage.bookId === selectedBook.id &&
              model.passage.chapter === chapter,
            disabled: model.readingLoading,
            onPress: BibleMessage.OpenChapter({
              reference: `${selectedBook.name} ${chapter}`,
            }),
          }),
        ),
      ),
    ),
  );
}

function renderRead(h: Native.H<BibleMessage>, model: BibleModel) {
  if (model.readingLoading && model.passage === null) {
    return h.view
      .style({ gap: 12 })
      .children(
        caption(
          h,
          model.lastRequestedRef !== null
            ? `Opening ${model.lastRequestedRef}...`
            : "Opening passage...",
        ),
      );
  }

  if (model.readingProblem !== null && model.passage === null) {
    return h.view
      .style({ gap: 12 })
      .children(
        alert(h, model.readingProblem),
        button(h, "Try again", BibleMessage.RetryPassage(), { primary: true }),
        model.selectedTranslationId !== 0 &&
          button(h, "Read in World English Bible", BibleMessage.SwitchToWeb()),
        button(
          h,
          "Pick another chapter",
          BibleMessage.SelectTab({ tab: "browse" }),
        ),
      );
  }

  if (model.passage === null) {
    return h.view
      .style({ gap: 12 })
      .children(
        caption(
          h,
          "No chapter open yet. Pick a book and chapter to start reading.",
        ),
        button(
          h,
          "Browse books and chapters",
          BibleMessage.SelectTab({ tab: "browse" }),
          { primary: true },
        ),
        button(
          h,
          "Read John 3",
          BibleMessage.OpenChapter({ reference: "John 3" }),
        ),
      );
  }

  const passage: LoadedPassage = model.passage;
  const nav = adjacentChapters(passage.reference);

  return h.view.style({ gap: 16 }).children(
    h.view
      .style({ gap: 6 })
      .children(
        section(h, passage.reference),
        caption(h, passage.translationTitle),
      ),
    model.readingLoading && caption(h, "Loading chapter..."),
    model.readingProblem !== null &&
      h.view
        .style({ gap: 8 })
        .children(
          alert(h, model.readingProblem),
          button(h, "Try again", BibleMessage.RetryPassage()),
          model.selectedTranslationId !== 0 &&
            button(
              h,
              "Read in World English Bible",
              BibleMessage.SwitchToWeb(),
            ),
        ),
    model.keepProblem !== null && alert(h, model.keepProblem),
    h.view.style({ flexDirection: "row", flexWrap: "wrap", gap: 8 }).children(
      button(
        h,
        nav.previous !== null ? `Previous (${nav.previous})` : "Previous",
        BibleMessage.PreviousChapter(),
        { disabled: model.readingLoading || nav.previous === null },
      ),
      button(
        h,
        nav.next !== null ? `Next (${nav.next})` : "Next",
        BibleMessage.NextChapter(),
        { disabled: model.readingLoading || nav.next === null },
      ),
      button(h, "Study chapter", BibleMessage.SelectTab({ tab: "study" }), {
        disabled: model.readingLoading,
      }),
      button(
        h,
        "Change book or translation",
        BibleMessage.SelectTab({ tab: "browse" }),
      ),
    ),
    caption(h, "Tap a verse to keep it, study it, or look up its words."),
    passage.verses.length === 0 &&
      caption(h, "No verses were returned for this passage."),
    ...passage.verses.map((verse, index) => {
      const kept = highlightForVerse(passage.chapterHighlights, verse);
      const isSelected = model.selectedVerseId === verse.verseId;
      const isKeeping = model.keepingVerseId === verse.verseId;
      const isRemoving =
        kept !== undefined && model.removingHighlightId === kept._id;
      const verseRef = `${passage.bookName} ${verse.label}`;
      const words = isSelected ? wordsFromVerseText(verse.text) : [];

      return h.view
        .key(verse.verseId)
        .style({
          gap: 8,
          paddingVertical: 10,
          paddingLeft: kept !== undefined ? 12 : 0,
          borderLeftWidth: kept !== undefined ? 3 : 0,
          borderLeftColor: colors.ink,
          borderBottomWidth: 1,
          borderBottomColor: colors.line,
        })
        .children(
          verse.heading !== null && section(h, verse.heading),
          Pressable(h, {
            props: { pressedStyle: { opacity: 0.7 } },
            onPress: BibleMessage.ToggleVerse({ verseId: verse.verseId }),
          })
            .prop("accessible", true)
            .prop("role", "button")
            .prop("accessibilityLabel", `${verseRef} ${verse.text}`)
            .style({ gap: 4 })
            .children(
              caption(
                h,
                kept !== undefined ? `${verse.label} · Kept` : verse.label,
              ),
              body(h, verse.text),
            ),
          ...verse.notes.map((note, noteIndex) =>
            caption(h, `Note ${noteIndex + 1}: ${note}`).key(
              `${verse.verseId}-note-${noteIndex}`,
            ),
          ),
          isSelected &&
            h.view.style({ gap: 10, paddingTop: 6 }).children(
              h.view
                .style({ flexDirection: "row", flexWrap: "wrap", gap: 8 })
                .children(
                  kept === undefined
                    ? button(
                        h,
                        isKeeping ? "Keeping..." : "Keep verse",
                        BibleMessage.KeepSelectedVerse({ verse }),
                        { primary: true, disabled: isKeeping },
                      )
                    : button(
                        h,
                        isRemoving ? "Removing..." : "Remove kept verse",
                        BibleMessage.AskRemoveHighlight({
                          highlightId: kept._id,
                          label: `${verseRef}: ${verse.text.slice(0, 80)}`,
                        }),
                        { danger: true, disabled: isRemoving },
                      ),
                  button(
                    h,
                    "Word study",
                    BibleMessage.OpenWordStudyFromVerse({
                      reference: verseRef,
                      word: words[0] ?? "",
                    }),
                  ),
                  button(
                    h,
                    "Study from verse",
                    BibleMessage.OpenStudyFromVerse({ verseIndex: index }),
                  ),
                ),
              words.length > 0 &&
                h.view.style({ gap: 6 }).children(
                  caption(h, "Look up a word from this verse:"),
                  h.view
                    .style({ flexDirection: "row", flexWrap: "wrap", gap: 6 })
                    .children(
                      ...words.slice(0, 12).map((word) =>
                        chip(h, {
                          id: `${verse.verseId}-word-${word}`,
                          label: word,
                          onPress: BibleMessage.OpenWordStudyFromVerse({
                            reference: verseRef,
                            word,
                          }),
                        }),
                      ),
                    ),
                ),
            ),
        );
    }),
    h.view.style({ flexDirection: "row", flexWrap: "wrap", gap: 8 }).children(
      button(
        h,
        nav.previous !== null
          ? `Previous chapter (${nav.previous})`
          : "Previous chapter",
        BibleMessage.PreviousChapter(),
        { disabled: model.readingLoading || nav.previous === null },
      ),
      button(
        h,
        nav.next !== null ? `Next chapter (${nav.next})` : "Next chapter",
        BibleMessage.NextChapter(),
        {
          primary: true,
          disabled: model.readingLoading || nav.next === null,
        },
      ),
    ),
    caption(h, passage.copyright),
  );
}

function renderKept(h: Native.H<BibleMessage>, model: BibleModel) {
  const hasAnything =
    model.keptVerses.length > 0 || model.keptPassages.length > 0;

  return h.view.style({ gap: 18 }).children(
    h.view
      .style({
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
      })
      .children(
        section(h, "Kept verses and passages"),
        button(
          h,
          model.keptLoading ? "Loading..." : "Refresh",
          BibleMessage.RefreshKept(),
          { disabled: model.keptLoading },
        ),
      ),
    model.keptLoading && caption(h, "Loading kept verses..."),
    model.keptProblem !== null &&
      h.view
        .style({ gap: 8 })
        .children(
          alert(h, model.keptProblem),
          button(h, "Try again", BibleMessage.RefreshKept()),
        ),
    !model.keptLoading &&
      model.keptProblem === null &&
      !hasAnything &&
      caption(
        h,
        "No kept verses yet. Open a chapter and tap a verse to keep it, or keep a related passage from a study.",
      ),
    model.keptVerses.length > 0 &&
      h.view.style({ gap: 12 }).children(
        section(h, `Kept verses (${model.keptVerses.length})`),
        ...model.keptVerses.map((entry) =>
          card(h, `kept-verse-${entry.highlightId}`).children(
            caption(h, entry.title),
            body(h, entry.text),
            h.view
              .style({ flexDirection: "row", flexWrap: "wrap", gap: 8 })
              .children(
                parseBibleReference(entry.title) !== null &&
                  button(
                    h,
                    "Open chapter",
                    BibleMessage.OpenKeptPassage({ reference: entry.title }),
                    { disabled: model.readingLoading },
                  ),
                button(
                  h,
                  model.removingHighlightId === entry.highlightId
                    ? "Removing..."
                    : "Remove",
                  BibleMessage.AskRemoveHighlight({
                    highlightId: entry.highlightId,
                    label: `${entry.title}: ${entry.text.slice(0, 80)}`,
                  }),
                  {
                    danger: true,
                    disabled: model.removingHighlightId === entry.highlightId,
                  },
                ),
              ),
          ),
        ),
      ),
    model.keptPassages.length > 0 &&
      h.view.style({ gap: 12 }).children(
        section(h, `Kept passages (${model.keptPassages.length})`),
        ...model.keptPassages.map((item) =>
          card(h, `kept-passage-${item._id}`).children(
            section(h, item.reference),
            caption(h, `${item.estimatedReadMinutes} min read`),
            ...item.origins.map((origin, idx) =>
              caption(
                h,
                `From ${origin.sourceReference}: ${origin.reason}`,
              ).key(`origin-${item._id}-${idx}`),
            ),
            h.view
              .style({ flexDirection: "row", flexWrap: "wrap", gap: 8 })
              .children(
                button(
                  h,
                  "Open passage",
                  BibleMessage.OpenKeptPassage({ reference: item.reference }),
                  { primary: true, disabled: model.readingLoading },
                ),
                button(
                  h,
                  model.removingKeepId === item._id ? "Removing..." : "Remove",
                  BibleMessage.AskRemoveKeptPassage({
                    keepId: item._id,
                    reference: item.reference,
                  }),
                  {
                    danger: true,
                    disabled: model.removingKeepId === item._id,
                  },
                ),
              ),
          ),
        ),
      ),
  );
}

function renderFinding(
  h: Native.H<BibleMessage>,
  finding: StudyFinding,
  runId: string,
  model: BibleModel,
) {
  const anchorRef =
    parseReferenceFromKey(finding.anchor.verseId) ?? finding.anchor.verseId;

  return card(h, `finding-${finding.findingId}`).children(
    caption(h, `${lensLabel(finding.lens)} · ${anchorRef}`),
    finding.heading !== undefined && section(h, finding.heading),
    caption(h, `"${finding.anchor.quote}"`),
    body(h, finding.observation),
    body(h, finding.consequence),
    ...finding.interpretations.map((interp, idx) =>
      h.view
        .key(`interp-${finding.findingId}-${idx}`)
        .style({ gap: 4 })
        .children(
          caption(h, `Interpretation ${idx + 1}`),
          body(h, interp.position),
          ...interp.limitations.map((limit, limitIdx) =>
            caption(h, limit).key(
              `interp-limit-${finding.findingId}-${idx}-${limitIdx}`,
            ),
          ),
        ),
    ),
    ...finding.limitations.map((limit, idx) =>
      caption(h, `Limit: ${limit}`).key(`limit-${finding.findingId}-${idx}`),
    ),
    finding.relatedPassages.length > 0 &&
      h.view.style({ gap: 8 }).children(
        caption(h, "Related passages"),
        ...finding.relatedPassages.map((related) => {
          const refLabel =
            parseReferenceFromKey(related.referenceKey) ?? related.referenceKey;
          const alreadyKept =
            model.keptCitationKeys.includes(related.referenceKey) ||
            model.keptPassages.some(
              (kept) => kept.referenceKey === related.referenceKey,
            );
          const isKeeping = model.keepingCitationKey === related.referenceKey;
          return h.view
            .key(`related-${finding.findingId}-${related.referenceKey}`)
            .style({ gap: 4 })
            .children(
              caption(h, `${refLabel} (${relationLabel(related.relation)})`),
              body(h, related.explanation),
              h.view
                .style({ flexDirection: "row", flexWrap: "wrap", gap: 8 })
                .children(
                  button(
                    h,
                    `Open ${refLabel}`,
                    BibleMessage.OpenChapter({ reference: refLabel }),
                    { disabled: model.readingLoading },
                  ),
                  button(
                    h,
                    keepLabel(alreadyKept, isKeeping),
                    BibleMessage.KeepStudyCitation({
                      runId,
                      findingId: finding.findingId,
                      referenceKey: related.referenceKey,
                    }),
                    { disabled: alreadyKept || isKeeping },
                  ),
                ),
            );
        }),
      ),
  );
}

function renderStudyDetail(
  h: Native.H<BibleMessage>,
  model: BibleModel,
  passage: LoadedPassage,
) {
  if (model.studyLoading && model.studyBundle === null) {
    return h.view
      .style({ gap: 12 })
      .children(
        button(h, "All studies", BibleMessage.CloseStudy()),
        caption(h, "Opening study..."),
      );
  }

  if (model.studyProblem !== null && model.studyBundle === null) {
    return h.view.style({ gap: 12 }).children(
      button(h, "All studies", BibleMessage.CloseStudy()),
      alert(h, model.studyProblem),
      button(h, "Try again", BibleMessage.RetryStudyDetail(), {
        primary: true,
      }),
    );
  }

  if (model.studyBundle === null) {
    return h.view
      .style({ gap: 12 })
      .children(
        button(h, "All studies", BibleMessage.CloseStudy()),
        caption(h, "No study selected."),
      );
  }

  const bundle: LoadedStudyBundle = model.studyBundle;
  const detail = bundle.detail;
  const activeRun = detail.activeRun;
  const publishedRun = detail.publishedRun;
  const isRunning =
    activeRun !== null &&
    (activeRun.status === "queued" || activeRun.status === "running");
  const isOutdated = detail.sourceHash !== passage.sourceHash;
  const title =
    parseReferenceFromKey(detail.selection.referenceKey) ??
    detail.selection.referenceKey;

  const hasActiveFollowUp = bundle.followUps.some(
    (item) => item.status === "queued" || item.status === "running",
  );

  return h.view.style({ gap: 18 }).children(
    button(h, "All studies", BibleMessage.CloseStudy()),
    section(h, title),

    isRunning &&
      card(h, "study-progress").children(
        body(
          h,
          activeRun.status === "queued"
            ? "The study is waiting to start."
            : "Preparing your study.",
        ),
        caption(
          h,
          "You can keep reading while this finishes. Results will appear automatically.",
        ),
        publishedRun !== null &&
          caption(
            h,
            "Your previous saved result stays below until the new run is ready.",
          ),
        button(
          h,
          model.studyBusy ? "Stopping..." : "Stop study",
          BibleMessage.CancelActiveStudy(),
          { danger: true, disabled: model.studyBusy },
        ),
      ),

    !isRunning &&
      activeRun !== null &&
      (activeRun.status === "failed" || activeRun.status === "cancelled") &&
      alert(
        h,
        activeRun.status === "cancelled"
          ? "The last study run was stopped."
          : "The last study run did not finish. Try refreshing the study.",
      ),

    model.studyProblem !== null && alert(h, model.studyProblem),

    publishedRun === null &&
      !isRunning &&
      caption(h, "No saved result yet. Run or retry the study below."),

    publishedRun !== null &&
      h.view.style({ gap: 16 }).children(
        publishedRun.teaching !== null &&
          card(h, "study-teaching").children(
            section(h, publishedRun.teaching.title),
            caption(h, "Central reading"),
            body(h, publishedRun.teaching.centralReading.text),
            caption(h, "Context"),
            body(h, publishedRun.teaching.context.text),
            caption(h, "Application"),
            body(h, publishedRun.teaching.application.principle.text),
            publishedRun.teaching.application.today !== null &&
              body(h, publishedRun.teaching.application.today),
            caption(h, "Boundary"),
            body(h, publishedRun.teaching.application.boundary.text),
          ),

        bundle.findings.length === 0 &&
          publishedRun.teaching === null &&
          caption(h, "No findings were recorded for this selection."),

        ...bundle.findings.map((finding) =>
          renderFinding(h, finding, publishedRun.runId, model),
        ),

        h.view.style({ gap: 12 }).children(
          section(h, "Follow-up questions"),
          bundle.followUps.length === 0 &&
            caption(
              h,
              "Ask a question about this saved study and its sources.",
            ),
          ...bundle.followUps.map((item) =>
            card(h, `followup-${item.id}`).children(
              caption(h, "Your question"),
              body(h, item.question),
              (item.status === "queued" || item.status === "running") &&
                h.view.style({ gap: 8 }).children(
                  caption(
                    h,
                    item.status === "queued"
                      ? "Waiting to answer..."
                      : "Writing answer...",
                  ),
                  button(
                    h,
                    model.cancellingFollowUpId === item.id
                      ? "Stopping..."
                      : "Stop answer",
                    BibleMessage.CancelFollowUp({ id: item.id }),
                    {
                      danger: true,
                      disabled: model.cancellingFollowUpId === item.id,
                    },
                  ),
                ),
              item.status === "cancelled" && caption(h, "Answer stopped."),
              item.status === "failed" &&
                alert(h, "Could not answer this question."),
              item.answer !== null &&
                h.view
                  .style({ gap: 6 })
                  .children(
                    caption(h, coverageLabel(item.answer.evidenceCoverage)),
                    body(h, item.answer.answer),
                  ),
            ),
          ),
          model.followUpProblem !== null && alert(h, model.followUpProblem),
          h.input
            .prop("value", model.followUpInput)
            .prop("placeholder", "Ask a follow-up question about this study")
            .prop("multiline", true)
            .prop("editable", !model.followUpSending && !hasActiveFollowUp)
            .style(inputStyle)
            .on("input", ({ value }) =>
              BibleMessage.FollowUpInputChanged({ value }),
            ),
          button(
            h,
            model.followUpSending ? "Sending..." : "Ask follow-up",
            BibleMessage.SubmitFollowUp(),
            {
              primary: true,
              disabled:
                model.followUpSending ||
                hasActiveFollowUp ||
                isRunning ||
                model.followUpInput.trim().length === 0,
            },
          ),
        ),

        (publishedRun.sources.length > 0 || bundle.extraSources.length > 0) &&
          h.view.style({ gap: 10 }).children(
            section(h, "Saved sources"),
            caption(h, "Tap a source to inspect its text and license."),
            ...publishedRun.sources.map((src) =>
              row(h, {
                id: `src-${src.evidenceId}`,
                title: src.title,
                note:
                  parseReferenceFromKey(src.referenceKey) ?? src.referenceKey,
                onPress: BibleMessage.OpenEvidence({
                  evidenceId: src.evidenceId,
                }),
              }),
            ),
            ...bundle.extraSources.map((src) =>
              row(h, {
                id: `extra-src-${src.evidenceId}`,
                title: src.source.title,
                note: `${src.locator} · Follow-up source`,
                onPress: BibleMessage.OpenEvidence({
                  evidenceId: src.evidenceId,
                }),
              }),
            ),
          ),

        model.selectedEvidenceId !== null &&
          card(h, "evidence-viewer").children(
            section(h, "Source excerpt"),
            model.evidenceLoading && caption(h, "Loading source..."),
            model.evidenceProblem !== null &&
              h.view.style({ gap: 8 }).children(
                alert(h, model.evidenceProblem),
                button(
                  h,
                  "Try again",
                  BibleMessage.OpenEvidence({
                    evidenceId: model.selectedEvidenceId,
                  }),
                ),
              ),
            model.loadedEvidence !== null &&
              h.view
                .style({ gap: 6 })
                .children(
                  caption(
                    h,
                    `${model.loadedEvidence.source.title} · ${model.loadedEvidence.locator}`,
                  ),
                  body(h, model.loadedEvidence.excerpt),
                  caption(h, model.loadedEvidence.source.attribution),
                  caption(h, `License: ${model.loadedEvidence.source.rights}`),
                  ...model.loadedEvidence.limitations.map((limit, idx) =>
                    caption(h, limit).key(`ev-limit-${idx}`),
                  ),
                ),
            button(h, "Close source", BibleMessage.CloseEvidence()),
          ),

        publishedRun.coverage.length > 0 &&
          h.view.style({ gap: 8 }).children(
            section(h, "Coverage"),
            ...publishedRun.coverage.map((item) =>
              h.view
                .key(`cov-${item.lens}`)
                .style({ gap: 2 })
                .children(
                  caption(h, `${lensLabel(item.lens)}: ${item.status}`),
                  caption(h, item.reason),
                ),
            ),
          ),
      ),

    card(h, "study-controls").children(
      isOutdated &&
        alert(
          h,
          "The saved text of this passage changed after this study. Start a fresh study from the list.",
        ),
      !isRunning &&
        !isOutdated &&
        button(
          h,
          studyLabel(model.studyBusy, publishedRun !== null),
          BibleMessage.RefreshActiveStudy(),
          { disabled: model.studyBusy },
        ),
      caption(h, "A new run can cost money."),
      button(
        h,
        "Delete study",
        BibleMessage.AskDeleteStudy({ studyId: detail.studyId }),
        { danger: true, disabled: model.studyBusy },
      ),
    ),
  );
}

function verseRangeLabel(
  passage: LoadedPassage,
  start: LoadedPassage["verses"][number] | undefined,
  end: LoadedPassage["verses"][number] | undefined,
): string {
  if (start === undefined || end === undefined) return passage.reference;
  const first = `${passage.bookName} ${start.label}`;
  return start.verse === end.verse ? first : `${first}-${end.verse}`;
}

function studyNote(published: boolean, active: boolean): string {
  if (published) return "Saved result ready";
  return active ? "In progress" : "No result yet";
}

function studyLabel(busy: boolean, published: boolean): string {
  if (busy) return "Starting...";
  return published ? "Refresh study" : "Retry study";
}

function openLabel(loading: boolean, reference: string | undefined): string {
  if (loading) return "Opening...";
  return reference === undefined ? "Open passage" : `Open ${reference}`;
}

function keepLabel(kept: boolean, keeping: boolean): string {
  if (kept) return "Kept";
  return keeping ? "Keeping..." : "Keep passage";
}

function renderStudy(h: Native.H<BibleMessage>, model: BibleModel) {
  if (model.passage === null) {
    return h.view
      .style({ gap: 12 })
      .children(
        section(h, "Passage study"),
        caption(
          h,
          "Open a chapter first to start a study or view saved studies for that chapter.",
        ),
        button(
          h,
          "Browse books and chapters",
          BibleMessage.SelectTab({ tab: "browse" }),
          { primary: true },
        ),
      );
  }

  const passage: LoadedPassage = model.passage;
  if (model.activeStudyId !== null) {
    return renderStudyDetail(h, model, passage);
  }

  const verses = passage.verses;
  const maxIndex = Math.max(0, verses.length - 1);
  const startIdx = Math.min(model.studyStartIndex, maxIndex);
  const endIdx = Math.min(
    Math.max(model.studyEndIndex, startIdx),
    Math.min(maxIndex, startIdx + STUDY_VERSE_LIMIT - 1),
  );
  const startVerse = verses[startIdx];
  const endVerse = verses[endIdx];
  const rangeLabel = verseRangeLabel(passage, startVerse, endVerse);

  return h.view.style({ gap: 20 }).children(
    h.view.style({ gap: 10 }).children(
      section(h, `Study ${passage.reference}`),
      caption(
        h,
        "A study reads the World English Bible, even when you read another edition. Each new study can cost money.",
      ),
      verses.length === 0 &&
        caption(h, "No verses are available to select in this passage."),
      verses.length > 0 &&
        card(h, "study-range").children(
          section(h, rangeLabel),
          h.view
            .style({ flexDirection: "row", flexWrap: "wrap", gap: 8 })
            .children(
              caption(
                h,
                `First verse: ${startVerse !== undefined ? startVerse.label : ""}`,
              ),
              button(
                h,
                "Earlier",
                BibleMessage.SetStudyStart({
                  index: Math.max(0, startIdx - 1),
                }),
                { disabled: startIdx <= 0 },
              ),
              button(
                h,
                "Later",
                BibleMessage.SetStudyStart({
                  index: Math.min(maxIndex, startIdx + 1),
                }),
                { disabled: startIdx >= maxIndex },
              ),
            ),
          h.view
            .style({ flexDirection: "row", flexWrap: "wrap", gap: 8 })
            .children(
              caption(
                h,
                `Last verse: ${endVerse !== undefined ? endVerse.label : ""}`,
              ),
              button(
                h,
                "Shorter",
                BibleMessage.SetStudyEnd({
                  index: Math.max(startIdx, endIdx - 1),
                }),
                { disabled: endIdx <= startIdx },
              ),
              button(
                h,
                "Longer",
                BibleMessage.SetStudyEnd({
                  index: Math.min(
                    maxIndex,
                    startIdx + STUDY_VERSE_LIMIT - 1,
                    endIdx + 1,
                  ),
                }),
                {
                  disabled:
                    endIdx >= maxIndex ||
                    endIdx >= startIdx + STUDY_VERSE_LIMIT - 1,
                },
              ),
            ),
          model.studyStartProblem !== null && alert(h, model.studyStartProblem),
          button(
            h,
            model.studyStarting ? "Starting study..." : "Start study",
            BibleMessage.StartNewStudy(),
            { primary: true, disabled: model.studyStarting },
          ),
        ),
    ),

    h.view.style({ gap: 10 }).children(
      h.view
        .style({
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
        })
        .children(
          section(h, "Saved studies"),
          button(
            h,
            model.studyListLoading ? "Loading..." : "Refresh",
            BibleMessage.RefreshStudies(),
            { disabled: model.studyListLoading },
          ),
        ),
      model.studyListLoading && caption(h, "Loading saved studies..."),
      model.studyListProblem !== null &&
        h.view
          .style({ gap: 8 })
          .children(
            alert(h, model.studyListProblem),
            button(h, "Try again", BibleMessage.RefreshStudies()),
          ),
      !model.studyListLoading &&
        model.studyListProblem === null &&
        passage.studies.length === 0 &&
        caption(h, "No deep studies for this passage yet."),
      ...passage.studies.map((item) => {
        const label =
          parseReferenceFromKey(item.selection.referenceKey) ??
          item.selection.referenceKey;
        const note = studyNote(
          item.publishedRunId !== null,
          item.activeRunId !== null,
        );
        return row(h, {
          id: `study-${item.studyId}`,
          title: label,
          note,
          onPress: BibleMessage.OpenStudy({ studyId: item.studyId }),
        });
      }),
    ),
  );
}

function renderWords(h: Native.H<BibleMessage>, model: BibleModel) {
  const selectedVerse =
    model.passage !== null && model.selectedVerseId !== null
      ? model.passage.verses.find(
          (verse) => verse.verseId === model.selectedVerseId,
        )
      : undefined;
  const quickWords =
    selectedVerse !== undefined ? wordsFromVerseText(selectedVerse.text) : [];
  const original = model.originalResult;
  const selectedWord =
    original !== null && model.selectedOriginalIndex !== null
      ? original.words[model.selectedOriginalIndex]
      : undefined;
  const matchingEntries =
    original !== null && selectedWord !== undefined
      ? original.entries.filter((entry) =>
          selectedWord.strongs.includes(entry.id),
        )
      : [];
  const matchingOccurrences =
    original !== null && selectedWord !== undefined
      ? original.occurrences.filter((group) =>
          selectedWord.strongs.includes(group.id),
        )
      : [];

  return h.view.style({ gap: 22 }).children(
    h.view.style({ gap: 10 }).children(
      section(h, "English meaning"),
      quickWords.length > 0 &&
        h.view.style({ gap: 6 }).children(
          caption(h, "Words from your selected verse:"),
          h.view
            .style({ flexDirection: "row", flexWrap: "wrap", gap: 6 })
            .children(
              ...quickWords.slice(0, 14).map((word) =>
                chip(h, {
                  id: `quick-word-${word}`,
                  label: word,
                  selected:
                    model.wordInput.trim().toLowerCase() === word.toLowerCase(),
                  disabled: model.wordLoading,
                  onPress: BibleMessage.DefineWord({ word }),
                }),
              ),
            ),
        ),
      h.input
        .prop("value", model.wordInput)
        .prop("placeholder", "One English word from the verse")
        .prop("autoCorrect", false)
        .prop("autoCapitalize", "none")
        .prop("returnKeyType", "search")
        .prop("editable", !model.wordLoading)
        .style(inputStyle)
        .on("input", ({ value }) => BibleMessage.WordInputChanged({ value }))
        .on("submit", () =>
          BibleMessage.DefineWord({ word: model.wordInput.trim() }),
        ),
      button(
        h,
        model.wordLoading ? "Looking up..." : "Define word",
        BibleMessage.DefineWord({ word: model.wordInput.trim() }),
        {
          primary: true,
          disabled: model.wordLoading || model.wordInput.trim().length === 0,
        },
      ),
      model.wordProblem !== null &&
        h.view
          .style({ gap: 8 })
          .children(
            alert(h, model.wordProblem),
            button(
              h,
              "Try again",
              BibleMessage.DefineWord({ word: model.wordInput.trim() }),
            ),
          ),
      model.wordResult !== null &&
        model.wordResult.entries.length === 0 &&
        caption(
          h,
          `No English dictionary entry was found for "${model.wordResult.word}".`,
        ),
      model.wordResult !== null &&
        model.wordResult.entries.length > 0 &&
        card(h, "english-result").children(
          section(h, model.wordResult.word),
          ...model.wordResult.entries.map((entry, entryIdx) =>
            h.view
              .key(`eng-entry-${entryIdx}`)
              .style({ gap: 8 })
              .children(
                entry.phonetic.length > 0 && caption(h, entry.phonetic),
                ...entry.meanings.map((meaning, mIdx) =>
                  h.view
                    .key(`eng-meaning-${entryIdx}-${mIdx}`)
                    .style({ gap: 4 })
                    .children(
                      caption(h, meaning.partOfSpeech),
                      ...meaning.definitions.map((def, dIdx) =>
                        body(h, def).key(`eng-def-${entryIdx}-${mIdx}-${dIdx}`),
                      ),
                    ),
                ),
                caption(h, `From Free Dictionary API · ${entry.license.name}`),
              ),
          ),
          caption(
            h,
            "General English meanings are not checked against this verse or its original language.",
          ),
        ),
    ),

    h.view.style({ gap: 10 }).children(
      section(h, "Original language words"),
      caption(
        h,
        "Enter one verse, such as John 3:16 or Psalms 23:1, to inspect the Greek or Hebrew words.",
      ),
      h.input
        .prop("value", model.originalRefInput)
        .prop("placeholder", "Single verse, for example John 3:16")
        .prop("autoCorrect", false)
        .prop("returnKeyType", "go")
        .prop("editable", !model.originalLoading)
        .style(inputStyle)
        .on("input", ({ value }) => BibleMessage.OriginalRefChanged({ value }))
        .on("submit", () =>
          BibleMessage.LoadOriginalWords({
            reference: model.originalRefInput.trim(),
          }),
        ),
      button(
        h,
        model.originalLoading
          ? "Loading original words..."
          : "Load original words",
        BibleMessage.LoadOriginalWords({
          reference: model.originalRefInput.trim(),
        }),
        {
          primary: true,
          disabled:
            model.originalLoading || model.originalRefInput.trim().length === 0,
        },
      ),
      model.originalProblem !== null &&
        h.view.style({ gap: 8 }).children(
          alert(h, model.originalProblem),
          button(
            h,
            "Try again",
            BibleMessage.LoadOriginalWords({
              reference: model.originalRefInput.trim(),
            }),
          ),
        ),
      original !== null &&
        h.view.style({ gap: 14 }).children(
          h.view
            .style({ gap: 4 })
            .children(
              section(h, `${original.reference} (${original.language})`),
              caption(h, original.edition),
            ),
          ...original.notices.map((notice, idx) =>
            caption(h, notice).key(`word-notice-${idx}`),
          ),
          original.words.length === 0 &&
            caption(h, "No original words were returned for this verse."),
          h.view
            .style({ flexDirection: "row", flexWrap: "wrap", gap: 8 })
            .children(
              ...original.words.map((word, index) =>
                chip(h, {
                  id: `orig-word-${index}`,
                  label:
                    word.strongs.length > 0
                      ? `${word.surface} (${word.strongs.join(", ")})`
                      : word.surface,
                  selected: model.selectedOriginalIndex === index,
                  onPress: BibleMessage.SelectOriginalWord({ index }),
                }),
              ),
            ),
          selectedWord !== undefined &&
            card(h, "selected-original-word").children(
              section(h, selectedWord.surface),
              selectedWord.lemma.length > 0 &&
                caption(h, `Lemma: ${selectedWord.lemma}`),
              selectedWord.strongs.length > 0 &&
                caption(h, `Strong's: ${selectedWord.strongs.join(", ")}`),
              selectedWord.morphology.length > 0 &&
                caption(h, `Morphology: ${selectedWord.morphology.join(", ")}`),
              matchingEntries.length === 0 &&
                caption(
                  h,
                  "No Strong's dictionary entry is listed for this word.",
                ),
              ...matchingEntries.map((entry) =>
                h.view
                  .key(`strongs-${entry.id}`)
                  .style({ gap: 4 })
                  .children(
                    caption(
                      h,
                      `${entry.id} · ${entry.lemma}${entry.transliteration.length > 0 ? ` (${entry.transliteration})` : ""}`,
                    ),
                    body(h, entry.definition),
                  ),
              ),
              ...matchingOccurrences.map((group) =>
                h.view
                  .key(`occ-${group.id}`)
                  .style({ gap: 4 })
                  .children(
                    caption(
                      h,
                      group.references.length > 0
                        ? `Other occurrences of ${group.id} in this book: ${group.references.join(", ")}`
                        : `No other occurrences of ${group.id} in this book.`,
                    ),
                  ),
              ),
              button(
                h,
                model.explainLoading
                  ? "Explaining word..."
                  : "Explain in context",
                BibleMessage.ExplainSelectedWord(),
                { primary: true, disabled: model.explainLoading },
              ),
              model.explainProblem !== null &&
                h.view
                  .style({ gap: 8 })
                  .children(
                    alert(h, model.explainProblem),
                    button(h, "Try again", BibleMessage.ExplainSelectedWord()),
                  ),
              model.explainResult !== null &&
                model.explainResult.wordIndex === model.selectedOriginalIndex &&
                model.explainResult.reference === original.reference &&
                h.view
                  .style({ gap: 4 })
                  .children(
                    caption(h, "Contextual explanation"),
                    body(h, model.explainResult.explanation),
                  ),
            ),
          original.sources.length > 0 &&
            h.view
              .style({ gap: 4 })
              .children(
                caption(h, "Sources"),
                ...original.sources.map((src, idx) =>
                  caption(
                    h,
                    `${src.title} (${src.license}): ${src.attribution}`,
                  ).key(`orig-src-${idx}`),
                ),
              ),
        ),
    ),
  );
}

export function renderBibleView(
  h: Native.H<BibleMessage>,
  canGoBack: boolean,
  model: BibleModel,
) {
  return page(h).children(
    scrollBody(h).children(
      canGoBack && button(h, "Back", BibleMessage.Back()),
      heading(h, "Bible"),
      model.status === null && caption(h, "Opening Bible..."),
      model.status === "no_server" &&
        h.view.style({ gap: 12 }).children(
          caption(h, "Connect your account to read and study the Bible."),
          button(h, "Connect your account", BibleMessage.OpenServer(), {
            primary: true,
          }),
        ),
      model.status === "signed_out" &&
        h.view
          .style({ gap: 12 })
          .children(
            caption(h, "Sign in to read and study the Bible."),
            button(h, "Sign in", BibleMessage.OpenSignIn(), { primary: true }),
          ),
      model.status === "offline" &&
        h.view.style({ gap: 12 }).children(
          alert(h, "Could not reach your server. Check your connection."),
          button(h, "Try again", BibleMessage.RetryStart(), {
            primary: true,
          }),
        ),
      model.status === "signed_in" &&
        model.setupLoading &&
        caption(h, "Loading Bibles..."),
      model.status === "signed_in" &&
        !model.setupLoading &&
        model.setupProblem !== null &&
        h.view.style({ gap: 12 }).children(
          alert(h, model.setupProblem),
          button(h, "Try again", BibleMessage.RetryStart(), {
            primary: true,
          }),
        ),
      model.status === "signed_in" &&
        !model.setupLoading &&
        model.setupProblem === null &&
        !model.bibleEnabled &&
        h.view
          .style({ gap: 12 })
          .children(
            caption(
              h,
              "Bible reading is turned off for your account. Turn it on to read and study passages.",
            ),
            button(
              h,
              model.enablingBible ? "Turning on..." : "Enable Bible reading",
              BibleMessage.EnableBible(),
              { primary: true, disabled: model.enablingBible },
            ),
            button(h, "Open Settings", BibleMessage.OpenSettings()),
          ),
      model.status === "signed_in" &&
        !model.setupLoading &&
        model.setupProblem === null &&
        model.bibleEnabled &&
        h.view.style({ gap: 20 }).children(
          Segmented(h, {
            props: {
              segments: TAB_LABELS,
              selected: TABS.indexOf(model.tab),
            },
            onChange: ({ index }) => {
              const next = TABS[index];
              return next !== undefined
                ? BibleMessage.SelectTab({ tab: next })
                : undefined;
            },
          }),
          model.tab === "browse" && renderBrowse(h, model),
          model.tab === "read" && renderRead(h, model),
          model.tab === "kept" && renderKept(h, model),
          model.tab === "study" && renderStudy(h, model),
          model.tab === "words" && renderWords(h, model),
        ),
    ),
  );
}
