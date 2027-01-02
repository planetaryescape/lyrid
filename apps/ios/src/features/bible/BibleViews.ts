import type { Native } from "@effect/ui-native";
import { ActivityIndicator, Pressable, Segmented } from "@effect/ui-native/kit";
import { type MenuSection, nativeButtons } from "../../ui/native";
import {
  emptyState,
  field,
  filledButton,
  group,
  hairline,
  hairlineRow,
  loading,
  problem,
  quietButton,
  screenScroll,
  searchField,
  sectionLabel,
  sheet,
  text,
  textButton,
  title,
  topBar,
  edgeScreen,
  tabBarClearance,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import {
  adjacentChapters,
  BIBLE_BOOKS,
  coverageLabel,
  editionMatches,
  findBookById,
  languageName,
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
  type HighlightItem,
  type LoadedPassage,
  type LoadedStudyBundle,
  type StudyFinding,
  type VerseItem,
} from "./BibleSchemas";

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
  const selected = options.selected === true;
  return Pressable(h, {
    props: {
      disabled: options.disabled === true,
      pressedStyle: { opacity: 0.65 },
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
      borderRadius: 6,
      backgroundColor: selected ? theme.ink : theme.chip,
    })
    .children(
      text(h, options.label, type.button, selected ? theme.page : theme.soft),
    );
}

function surfaceCard<M>(h: Native.H<M>, key: string) {
  return h.view.key(key).style({
    backgroundColor: theme.surface,
    borderRadius: 26,
    overflow: "hidden",
  });
}

function insetHairline<M>(h: Native.H<M>) {
  return h.view.style({ paddingHorizontal: 16 }).children(hairline(h));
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

function editionButtonRow(
  h: Native.H<BibleMessage>,
  options: {
    readonly id: number;
    readonly title: string;
    readonly subtitle: string;
    readonly opening: boolean;
    readonly disabled: boolean;
  },
) {
  return Pressable(h, {
    props: {
      disabled: options.disabled,
      pressedStyle: { backgroundColor: theme.lit },
    },
    onPress: BibleMessage.OpenEdition({ translationId: options.id }),
  })
    .key(`edition-${options.id}`)
    .prop("testID", `edition-${options.id}`)
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", `${options.title}, ${options.subtitle}`)
    .style({
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: 16,
      paddingVertical: 12,
      minHeight: 58,
      gap: 12,
    })
    .children(
      h.view
        .style({ flex: 1, gap: 3 })
        .children(
          text(
            h,
            options.title,
            { fontFamily: serif, fontSize: 17 },
            theme.ink,
          ),
          text(h, options.subtitle, type.caption, theme.muted),
        ),
      h.view
        .style({ width: 20, alignItems: "center" })
        .children(
          options.opening &&
            ActivityIndicator(h, { props: { color: theme.muted } }),
        ),
    );
}

function renderShelf(h: Native.H<BibleMessage>, model: BibleModel) {
  const licensed = model.translations.filter((item) => item.id !== 0);
  const languages = Array.from(
    new Set(licensed.map((item) => item.language)),
  ).sort();
  const matches = licensed.filter((item) =>
    editionMatches(item, model.editionQuery, model.selectedLanguage),
  );

  return h.view.style({ gap: 20 }).children(
    h.view.style({ gap: 8 }).children(
      surfaceCard(h, "bible-reference-card").children(
        h.view
          .style({
            paddingHorizontal: 16,
            minHeight: 52,
            justifyContent: "center",
          })
          .children(
            h.input
              .key("bible-reference-input")
              .prop("testID", "bible-reference-input")
              .prop("value", model.referenceInput)
              .prop("placeholder", "Passage, for example John 3:16–21")
              .prop("placeholderTextColor", theme.muted)
              .prop("accessibilityLabel", "Passage, for example John 3:16–21")
              .prop("autoCorrect", false)
              .prop("returnKeyType", "go")
              .prop("editable", !model.readingLoading)
              .style({
                minHeight: 44,
                fontSize: 17,
                color: theme.ink,
              })
              .on("input", ({ value }) =>
                BibleMessage.ReferenceInputChanged({ value }),
              )
              .on("submit", () =>
                BibleMessage.OpenEdition({ translationId: 0 }),
              ),
          ),
        model.askedReference &&
          model.referenceInput.trim().length === 0 &&
          h.view
            .style({ gap: 0 })
            .children(
              insetHairline(h),
              h.view
                .style({ paddingHorizontal: 16, paddingVertical: 12 })
                .children(
                  problem(h, "Type a passage first, then choose an edition."),
                ),
            ),
        model.referenceProblem !== null &&
          h.view
            .style({ gap: 0 })
            .children(
              insetHairline(h),
              h.view
                .style({ paddingHorizontal: 16, paddingVertical: 12 })
                .children(problem(h, model.referenceProblem)),
            ),
        insetHairline(h),
        editionButtonRow(h, {
          id: 0,
          title: "World English Bible",
          subtitle: "WEB · English",
          opening: model.openingEditionId === 0,
          disabled: model.readingLoading,
        }),
      ),
      text(
        h,
        "Enter a reference and choose an edition. Study notes and summaries use the public-domain World English Bible. Licensed text stays online.",
        { ...type.footnote, paddingHorizontal: 16 },
        theme.muted,
      ),
    ),

    model.readingProblem !== null &&
      surfaceCard(h, "bible-open-problem").children(
        h.view.style({ padding: 16, gap: 8 }).children(
          problem(h, model.readingProblem, {
            onPress: BibleMessage.RetryPassage(),
          }),
          model.selectedTranslationId !== 0 &&
            textButton(h, {
              label: "Read in World English Bible",
              onPress: BibleMessage.SwitchToWeb(),
            }),
        ),
      ),

    model.catalogueNotice !== null &&
      surfaceCard(h, "bible-catalogue-notice").children(
        h.view.style({ padding: 16 }).children(
          problem(h, model.catalogueNotice, {
            onPress: BibleMessage.RetryStart(),
          }),
        ),
      ),

    surfaceCard(h, "bible-filter-card").children(
      h.view
        .style({
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 16,
          minHeight: 52,
          gap: 12,
        })
        .children(
          text(h, "Language", type.body, theme.ink),
          nativeButtons(h, {
            id: "bible-language",
            look: "text",
            items: [
              {
                id: "language",
                title:
                  model.selectedLanguage === ""
                    ? "All languages"
                    : languageName(model.selectedLanguage),
                label: "Language",
                menu: [
                  {
                    items: [
                      {
                        id: "",
                        title: "All languages",
                        checked: model.selectedLanguage === "",
                      },
                      ...languages.map((code) => ({
                        id: code,
                        title: languageName(code),
                        checked: model.selectedLanguage === code,
                      })),
                    ],
                  },
                ],
              },
            ],
            onSelect: (language) => BibleMessage.SelectLanguage({ language }),
          }),
        ),
      insetHairline(h),
      h.view
        .style({
          paddingHorizontal: 16,
          minHeight: 52,
          justifyContent: "center",
        })
        .children(
          h.input
            .key("bible-edition-search")
            .prop("testID", "bible-edition-search")
            .prop("value", model.editionQuery)
            .prop("placeholder", "Find an edition")
            .prop("placeholderTextColor", theme.muted)
            .prop("accessibilityLabel", "Find an edition")
            .prop("autoCorrect", false)
            .style({
              minHeight: 44,
              fontSize: 17,
              color: theme.ink,
            })
            .on("input", ({ value }) =>
              BibleMessage.EditionQueryChanged({ value }),
            ),
        ),
    ),

    surfaceCard(h, "bible-editions-card").children(
      matches.length === 0
        ? h.view
            .style({ paddingHorizontal: 16, paddingVertical: 14 })
            .children(
              text(h, "No editions match your search.", type.body, theme.muted),
            )
        : h.view.children(
            ...matches.map((edition, index) =>
              h.view.key(`licensed-${edition.id}`).children(
                index > 0 && insetHairline(h),
                editionButtonRow(h, {
                  id: edition.id,
                  title: edition.title,
                  subtitle: `${edition.shortName} · ${languageName(edition.language)}`,
                  opening: model.openingEditionId === edition.id,
                  disabled: model.readingLoading,
                }),
              ),
            ),
          ),
    ),
  );
}

function renderBooks(h: Native.H<BibleMessage>, model: BibleModel) {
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

  return h.view.style({ gap: 20 }).children(
    h.view.style({ gap: 10 }).children(
      sectionLabel(h, "Quick start"),
      h.view.style({ flexDirection: "row", flexWrap: "wrap", gap: 8 }).children(
        ...STARTER_PASSAGES.map((item) =>
          chip(h, {
            id: `starter-${item.reference}`,
            label: `${item.reference} · ${item.minutes} min`,
            disabled: model.readingLoading,
            onPress: BibleMessage.OpenChapter({ reference: item.reference }),
          }),
        ),
      ),
    ),
    hairline(h),
    h.view.style({ gap: 12 }).children(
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
      searchField(h, {
        id: "bible-book-search",
        value: model.bookQuery,
        placeholder: "Filter books",
        onInput: (value) => BibleMessage.BookQueryChanged({ value }),
        onClear: BibleMessage.BookQueryChanged({ value: "" }),
      }),
      visibleBooks.length === 0 &&
        text(h, "No books match your search.", type.subheadline, theme.muted),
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
    ),
    hairline(h),
    h.view.style({ gap: 10 }).children(
      title(h, `${selectedBook.name} chapters`, type.title2),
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
    return loading(
      h,
      model.lastRequestedRef !== null
        ? `Opening ${model.lastRequestedRef}…`
        : "Opening passage…",
    );
  }

  if (model.readingProblem !== null && model.passage === null) {
    return h.view.style({ gap: 12 }).children(
      problem(h, model.readingProblem, {
        onPress: BibleMessage.RetryPassage(),
      }),
      model.selectedTranslationId !== 0 &&
        quietButton(h, {
          label: "Read in World English Bible",
          onPress: BibleMessage.SwitchToWeb(),
        }),
    );
  }

  if (model.passage === null) {
    return emptyState(h, {
      symbol: "book.closed",
      title: "No chapter open",
      detail: "Choose a passage to start reading.",
      action: {
        label: "Choose a passage",
        onPress: BibleMessage.SelectTab({ tab: "browse" }),
      },
    });
  }

  const passage: LoadedPassage = model.passage;
  const nav = adjacentChapters(passage.reference);

  return h.view.style({ gap: 16 }).children(
    h.view.style({ gap: 4 }).children(
      title(h, passage.reference, type.heading),
      h.view.style({ alignItems: "flex-start" }).children(
        nativeButtons(h, {
          id: "read-edition",
          look: "text",
          items: [
            {
              id: "edition",
              title: passage.translationTitle,
              label: "Edition",
              menu: [
                {
                  items: model.translations.map((item) => ({
                    id: `edition-${item.id}`,
                    title: `${item.title} (${item.shortName})`,
                    checked: item.id === passage.translationId,
                  })),
                },
              ],
            },
          ],
          onSelect: (item) => BibleMessage.MenuChosen({ item }),
        }),
      ),
    ),
    model.readingProblem !== null &&
      h.view.style({ gap: 8 }).children(
        problem(h, model.readingProblem, {
          onPress: BibleMessage.RetryPassage(),
        }),
        model.selectedTranslationId !== 0 &&
          textButton(h, {
            label: "Read in World English Bible",
            onPress: BibleMessage.SwitchToWeb(),
          }),
      ),
    model.keepProblem !== null && problem(h, model.keepProblem),
    passage.editionProblem !== null &&
      text(h, passage.editionProblem, type.footnote, theme.muted),
    passage.verses.length === 0 &&
      text(
        h,
        "No verses were returned for this passage.",
        type.subheadline,
        theme.muted,
      ),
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
          borderLeftWidth: kept !== undefined ? 2 : 0,
          borderLeftColor: theme.pencil,
          borderBottomWidth: 1,
          borderBottomColor: theme.rule,
        })
        .children(
          verse.heading !== null && title(h, verse.heading, type.rowTitle),
          Pressable(h, {
            props: { pressedStyle: { opacity: 0.65 } },
            onPress: BibleMessage.ToggleVerse({ verseId: verse.verseId }),
          })
            .prop("accessible", true)
            .prop("role", "button")
            .prop("accessibilityLabel", `${verseRef} ${verse.text}`)
            .style({ gap: 4 })
            .children(
              text(
                h,
                kept !== undefined ? `${verse.label} · Kept` : verse.label,
                type.caption,
                theme.muted,
              ),
              text(
                h,
                verse.text,
                { fontFamily: serif, fontSize: 18, lineHeight: 28 },
                theme.ink,
              ),
            ),
          ...verse.notes.map((note, noteIndex) =>
            text(
              h,
              `Note ${noteIndex + 1}: ${note}`,
              type.footnote,
              theme.muted,
            ).key(`${verse.verseId}-note-${noteIndex}`),
          ),
          isSelected &&
            h.view.style({ gap: 10, paddingTop: 4 }).children(
              h.view
                .style({ flexDirection: "row", flexWrap: "wrap", gap: 10 })
                .children(
                  kept === undefined
                    ? filledButton(h, {
                        label: isKeeping ? "Keeping…" : "Keep verse",
                        onPress: BibleMessage.KeepSelectedVerse({ verse }),
                        disabled: isKeeping,
                      })
                    : quietButton(h, {
                        label: isRemoving ? "Removing…" : "Remove kept verse",
                        onPress: BibleMessage.AskRemoveHighlight({
                          highlightId: kept._id,
                          label: `${verseRef}: ${verse.text.slice(0, 80)}`,
                        }),
                        danger: true,
                        disabled: isRemoving,
                      }),
                  quietButton(h, {
                    label: "Word study",
                    onPress: BibleMessage.OpenWordStudyFromVerse({
                      reference: verseRef,
                      word: words[0] ?? "",
                    }),
                  }),
                  quietButton(h, {
                    label: "Deep study",
                    onPress: BibleMessage.OpenStudyFromVerse({
                      verseIndex: index,
                    }),
                  }),
                ),
              words.length > 0 &&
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
        );
    }),
    h.view
      .style({
        flexDirection: "row",
        justifyContent: "space-between",
        gap: 12,
        paddingTop: 4,
      })
      .children(
        quietButton(h, {
          label: nav.previous ?? "Previous",
          onPress: BibleMessage.PreviousChapter(),
          disabled: model.readingLoading || nav.previous === null,
        }),
        filledButton(h, {
          label: nav.next ?? "Next",
          onPress: BibleMessage.NextChapter(),
          disabled: model.readingLoading || nav.next === null,
        }),
      ),
    text(h, passage.copyright, type.footnote, theme.muted),
  );
}

function renderKept(h: Native.H<BibleMessage>, model: BibleModel) {
  const hasAnything =
    model.keptVerses.length > 0 || model.keptPassages.length > 0;

  return h.view.style({ gap: 20 }).children(
    model.keptLoading &&
      model.keptVerses.length === 0 &&
      model.keptPassages.length === 0 &&
      model.keptProblem === null &&
      loading(h, "Loading kept passages…"),
    model.keptProblem !== null &&
      problem(h, model.keptProblem, { onPress: BibleMessage.RefreshKept() }),
    !model.keptLoading &&
      model.keptProblem === null &&
      !hasAnything &&
      emptyState(h, {
        symbol: "bookmark",
        title: "No kept passages yet",
        detail:
          "Keep a verse while reading or save a related passage from a study.",
      }),
    model.keptVerses.length > 0 &&
      h.view.style({ gap: 12 }).children(
        sectionLabel(h, "Kept verses"),
        ...model.keptVerses.map((entry) =>
          h.view
            .key(`kept-verse-${entry.highlightId}`)
            .style({
              gap: 6,
              paddingBottom: 14,
              borderBottomWidth: 1,
              borderBottomColor: theme.separator,
            })
            .children(
              text(h, entry.title, type.footnote, theme.muted),
              text(
                h,
                entry.text,
                { fontFamily: serif, fontSize: 17, lineHeight: 25 },
                theme.ink,
              ),
              h.view.style({ flexDirection: "row", gap: 16 }).children(
                parseBibleReference(entry.title) !== null &&
                  textButton(h, {
                    label: "Open chapter",
                    onPress: BibleMessage.OpenKeptPassage({
                      reference: entry.title,
                    }),
                    disabled: model.readingLoading,
                  }),
                textButton(h, {
                  label:
                    model.removingHighlightId === entry.highlightId
                      ? "Removing…"
                      : "Remove",
                  onPress: BibleMessage.AskRemoveHighlight({
                    highlightId: entry.highlightId,
                    label: `${entry.title}: ${entry.text.slice(0, 80)}`,
                  }),
                  danger: true,
                  disabled: model.removingHighlightId === entry.highlightId,
                }),
              ),
            ),
        ),
      ),
    model.keptPassages.length > 0 &&
      h.view.style({ gap: 12 }).children(
        sectionLabel(h, "Kept passages"),
        ...model.keptPassages.map((item) =>
          h.view
            .key(`kept-passage-${item._id}`)
            .style({
              gap: 6,
              paddingBottom: 14,
              borderBottomWidth: 1,
              borderBottomColor: theme.separator,
            })
            .children(
              title(h, item.reference, type.rowTitle),
              text(
                h,
                `${item.estimatedReadMinutes} min read`,
                type.footnote,
                theme.muted,
              ),
              ...item.origins.map((origin, idx) =>
                text(
                  h,
                  `From ${origin.sourceReference}: ${origin.reason}`,
                  type.footnote,
                  theme.muted,
                ).key(`origin-${item._id}-${idx}`),
              ),
              h.view.style({ flexDirection: "row", gap: 16 }).children(
                textButton(h, {
                  label: "Open passage",
                  onPress: BibleMessage.OpenKeptPassage({
                    reference: item.reference,
                  }),
                  disabled: model.readingLoading,
                }),
                textButton(h, {
                  label:
                    model.removingKeepId === item._id ? "Removing…" : "Remove",
                  onPress: BibleMessage.AskRemoveKeptPassage({
                    keepId: item._id,
                    reference: item.reference,
                  }),
                  danger: true,
                  disabled: model.removingKeepId === item._id,
                }),
              ),
            ),
        ),
      ),
  );
}

function studyNothing(outcome: string | null): string {
  const lead =
    outcome === "insufficient_evidence"
      ? "There is not enough verified evidence here for a responsible deeper assessment."
      : "The material reviewed for these verses gave no further finding of substance.";
  return `${lead} The coverage below describes what was reviewed, not everything that has been written about this passage.`;
}

function renderFinding(
  h: Native.H<BibleMessage>,
  finding: StudyFinding,
  runId: string,
  model: BibleModel,
) {
  const anchorRef =
    parseReferenceFromKey(finding.anchor.verseId) ?? finding.anchor.verseId;
  const readingStyle = { fontFamily: serif, fontSize: 17, lineHeight: 26 };

  return h.view
    .key(`finding-${finding.findingId}`)
    .style({ gap: 14 })
    .children(
      h.view
        .style({ gap: 4 })
        .children(
          text(h, lensLabel(finding.lens), type.footnote, theme.muted),
          finding.heading !== undefined &&
            title(h, finding.heading, type.rowTitle),
        ),
      h.view
        .style({
          paddingLeft: 14,
          borderLeftWidth: 2,
          borderLeftColor: theme.pencil,
          gap: 4,
        })
        .children(
          text(
            h,
            `${anchorRef} · World English Bible`,
            type.footnote,
            theme.soft,
          ),
          text(
            h,
            `“${finding.anchor.quote}”`,
            { fontFamily: serif, fontSize: 16, lineHeight: 24 },
            theme.soft,
          ),
        ),
      text(h, finding.observation, readingStyle, theme.ink),
      text(h, finding.consequence, readingStyle, theme.ink),
      finding.interpretations.length > 0 &&
        h.view.style({ gap: 8 }).children(
          title(
            h,
            finding.interpretations.length > 1
              ? "Different readings"
              : "Reading in the sources",
            { ...type.subheadline, fontWeight: "500" },
          ),
          ...finding.interpretations.map((interp, idx) =>
            h.view
              .key(`interp-${finding.findingId}-${idx}`)
              .style({ gap: 6 })
              .children(
                text(h, interp.position, readingStyle, theme.ink),
                ...interp.limitations.map((limit, limitIdx) =>
                  text(h, limit, type.subheadline, theme.muted).key(
                    `interp-limit-${finding.findingId}-${idx}-${limitIdx}`,
                  ),
                ),
              ),
          ),
        ),
      finding.limitations.length > 0 &&
        h.view
          .style({ gap: 6 })
          .children(
            ...finding.limitations.map((limit, idx) =>
              text(h, limit, type.subheadline, theme.muted).key(
                `limit-${finding.findingId}-${idx}`,
              ),
            ),
          ),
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
          .style({
            paddingLeft: 14,
            borderLeftWidth: 2,
            borderLeftColor: theme.rule,
            gap: 8,
          })
          .children(
            text(
              h,
              `${refLabel} · ${relationLabel(related.relation)}`,
              type.subheadline,
              theme.ink,
            ),
            text(h, related.explanation, readingStyle, theme.ink),
            h.view.style({ flexDirection: "row", gap: 16 }).children(
              textButton(h, {
                label: `Open ${refLabel}`,
                onPress: BibleMessage.OpenChapter({ reference: refLabel }),
                disabled: model.readingLoading,
              }),
              textButton(h, {
                label: keepLabel(alreadyKept, isKeeping),
                onPress: BibleMessage.KeepStudyCitation({
                  runId,
                  findingId: finding.findingId,
                  referenceKey: related.referenceKey,
                }),
                disabled: alreadyKept || isKeeping,
              }),
            ),
          );
      }),
    );
}

function renderStudyDetail(
  h: Native.H<BibleMessage>,
  model: BibleModel,
  passage: LoadedPassage,
) {
  if (
    model.studyLoading &&
    model.studyBundle === null &&
    model.studyProblem === null
  ) {
    return loading(h, "Opening the study…");
  }

  if (model.studyProblem !== null && model.studyBundle === null) {
    return problem(
      h,
      "This saved study could not load. Check your connection.",
      { onPress: BibleMessage.RetryStudyDetail() },
    );
  }

  if (model.studyBundle === null) {
    return text(h, "No study selected.", type.subheadline, theme.muted);
  }

  const bundle: LoadedStudyBundle = model.studyBundle;
  const detail = bundle.detail;
  const activeRun = detail.activeRun;
  const publishedRun = detail.publishedRun;
  const isRunning =
    activeRun !== null &&
    (activeRun.status === "queued" || activeRun.status === "running");
  const isOutdated = detail.sourceHash !== passage.sourceHash;
  const hasActiveFollowUp = bundle.followUps.some(
    (item) => item.status === "queued" || item.status === "running",
  );
  const readingStyle = { fontFamily: serif, fontSize: 17, lineHeight: 26 };

  return h.view.style({ gap: 24 }).children(
    isRunning &&
      h.view.style({ gap: 10 }).children(
        loading(
          h,
          activeRun.status === "queued"
            ? "The study is waiting to start."
            : "Preparing your study.",
        ),
        text(
          h,
          "You can close this page and keep reading. The study finishes on its own.",
          type.subheadline,
          theme.ink,
        ),
        publishedRun !== null &&
          text(
            h,
            "Your previous result stays below until a new one is ready.",
            type.subheadline,
            theme.ink,
          ),
        quietButton(h, {
          label: model.studyBusy ? "Stopping…" : "Stop study",
          onPress: BibleMessage.CancelActiveStudy(),
          disabled: model.studyBusy,
        }),
      ),

    !isRunning &&
      activeRun !== null &&
      (activeRun.status === "failed" || activeRun.status === "cancelled") &&
      problem(
        h,
        activeRun.status === "cancelled"
          ? "The last study run was stopped."
          : "The last study run did not finish.",
      ),

    model.studyProblem !== null && problem(h, model.studyProblem),

    publishedRun !== null &&
      h.view.style({ gap: 20 }).children(
        bundle.findings.length === 0 &&
          text(h, studyNothing(publishedRun.outcome), readingStyle, theme.ink),

        publishedRun.teaching !== null &&
          h.view
            .style({ gap: 12 })
            .children(
              title(h, publishedRun.teaching.title, type.title2),
              text(
                h,
                publishedRun.teaching.centralReading.text,
                readingStyle,
                theme.ink,
              ),
              title(h, "The passage in context", type.rowTitle),
              text(
                h,
                publishedRun.teaching.context.text,
                readingStyle,
                theme.ink,
              ),
            ),

        ...bundle.findings.map((finding) =>
          renderFinding(h, finding, publishedRun.runId, model),
        ),

        publishedRun.teaching !== null &&
          h.view
            .style({ gap: 12 })
            .children(
              hairline(h),
              title(h, "Reading this passage today", type.rowTitle),
              text(
                h,
                publishedRun.teaching.application.principle.text,
                readingStyle,
                theme.ink,
              ),
              publishedRun.teaching.application.today !== null &&
                text(
                  h,
                  publishedRun.teaching.application.today,
                  readingStyle,
                  theme.ink,
                ),
              title(h, "What this does not mean", type.rowTitle),
              text(
                h,
                publishedRun.teaching.application.boundary.text,
                readingStyle,
                theme.ink,
              ),
            ),

        h.view.style({ gap: 12 }).children(
          hairline(h),
          title(h, "Follow-up questions", type.rowTitle),
          ...bundle.followUps.map((item) =>
            h.view
              .key(`followup-${item.id}`)
              .style({
                gap: 6,
                paddingBottom: 12,
                borderBottomWidth: 1,
                borderBottomColor: theme.separator,
              })
              .children(
                text(h, item.question, type.headline, theme.ink),
                (item.status === "queued" || item.status === "running") &&
                  h.view.style({ gap: 8 }).children(
                    loading(
                      h,
                      item.status === "queued"
                        ? "Waiting to answer…"
                        : "Writing answer…",
                    ),
                    quietButton(h, {
                      label:
                        model.cancellingFollowUpId === item.id
                          ? "Stopping…"
                          : "Stop answer",
                      onPress: BibleMessage.CancelFollowUp({ id: item.id }),
                      disabled: model.cancellingFollowUpId === item.id,
                    }),
                  ),
                item.status === "cancelled" &&
                  text(h, "Answer stopped.", type.footnote, theme.muted),
                item.status === "failed" &&
                  problem(h, "Could not answer this question."),
                item.answer !== null &&
                  h.view
                    .style({ gap: 6 })
                    .children(
                      text(
                        h,
                        coverageLabel(item.answer.evidenceCoverage),
                        type.footnote,
                        theme.muted,
                      ),
                      text(h, item.answer.answer, readingStyle, theme.ink),
                    ),
              ),
          ),
          model.followUpProblem !== null && problem(h, model.followUpProblem),
          field(h, {
            id: "study-followup-input",
            label: "Ask a follow-up question",
            value: model.followUpInput,
            placeholder: "Ask about this study and its sources",
            multiline: true,
            editable: !model.followUpSending,
            onInput: (value) => BibleMessage.FollowUpInputChanged({ value }),
          }),
          filledButton(h, {
            label: model.followUpSending ? "Sending…" : "Ask follow-up",
            onPress: BibleMessage.SubmitFollowUp(),
            disabled:
              model.followUpSending ||
              hasActiveFollowUp ||
              isRunning ||
              model.followUpInput.trim().length === 0,
          }),
        ),

        (publishedRun.sources.length > 0 || bundle.extraSources.length > 0) &&
          h.view.style({ gap: 8 }).children(
            hairline(h),
            title(h, "Saved sources", type.rowTitle),
            ...publishedRun.sources.map((src) =>
              hairlineRow(h, {
                id: `src-${src.evidenceId}`,
                title: src.title,
                detail:
                  parseReferenceFromKey(src.referenceKey) ?? src.referenceKey,
                onPress: BibleMessage.OpenEvidence({
                  evidenceId: src.evidenceId,
                }),
              }),
            ),
            ...bundle.extraSources.map((src) =>
              hairlineRow(h, {
                id: `extra-src-${src.evidenceId}`,
                title: src.source.title,
                detail: `${src.locator} · Follow-up source`,
                onPress: BibleMessage.OpenEvidence({
                  evidenceId: src.evidenceId,
                }),
              }),
            ),
          ),

        publishedRun.coverage.length > 0 &&
          h.view.style({ gap: 8 }).children(
            hairline(h),
            title(h, "Coverage", type.rowTitle),
            ...publishedRun.coverage.map((item) =>
              h.view
                .key(`cov-${item.lens}`)
                .style({ gap: 2 })
                .children(
                  text(
                    h,
                    `${lensLabel(item.lens)}: ${item.status}`,
                    type.footnote,
                    theme.ink,
                  ),
                  text(h, item.reason, type.footnote, theme.muted),
                ),
            ),
          ),
      ),

    h.view.style({ gap: 12 }).children(
      hairline(h),
      !isRunning &&
        (isOutdated
          ? problem(
              h,
              "The saved text of this passage changed after this study. The study is out of date.",
            )
          : quietButton(h, {
              label: studyLabel(model.studyBusy, publishedRun !== null),
              onPress: BibleMessage.RefreshActiveStudy(),
              disabled: model.studyBusy,
            })),
      !isRunning &&
        text(h, "A new run can cost money.", type.footnote, theme.muted),
      textButton(h, {
        label: "Delete study",
        onPress: BibleMessage.AskDeleteStudy({ studyId: detail.studyId }),
        danger: true,
        disabled: model.studyBusy,
      }),
      textButton(h, {
        label: "How Deep study works",
        onPress: BibleMessage.OpenStudyHelp(),
      }),
    ),
  );
}

function studyNote(published: boolean, active: boolean): string {
  if (published) return "Saved result ready";
  return active ? "In progress" : "No result yet";
}

function studyLabel(busy: boolean, published: boolean): string {
  if (busy) return "Starting…";
  return published ? "Refresh study" : "Retry study";
}

function keepLabel(kept: boolean, keeping: boolean): string {
  if (kept) return "Kept";
  return keeping ? "Keeping…" : "Keep passage";
}

function renderStudy(h: Native.H<BibleMessage>, model: BibleModel) {
  if (model.passage === null) {
    return emptyState(h, {
      symbol: "text.magnifyingglass",
      title: "Deep study",
      detail: "Deep study needs a Bible passage that is saved in your account.",
      action: {
        label: "Choose a passage",
        onPress: BibleMessage.SelectTab({ tab: "browse" }),
      },
    });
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
  const endOptions = verses.slice(
    startIdx,
    Math.min(verses.length, startIdx + STUDY_VERSE_LIMIT),
  );

  return h.view.style({ gap: 22 }).children(
    h.view.style({ gap: 8 }).children(
      title(h, "Verses to study", { ...type.headline, paddingHorizontal: 16 }),
      verses.length > 0 &&
        surfaceCard(h, "study-choice-card").children(
          h.view
            .style({
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 16,
              minHeight: 52,
            })
            .children(
              text(h, "First verse", type.body, theme.ink),
              nativeButtons(h, {
                id: "study-first-verse",
                look: "text",
                items: [
                  {
                    id: "first",
                    title: startVerse !== undefined ? startVerse.label : "",
                    label: "First verse",
                    menu: [
                      {
                        items: verses.map((verse, idx) => ({
                          id: String(idx),
                          title: verse.label,
                          checked: idx === startIdx,
                        })),
                      },
                    ],
                  },
                ],
                onSelect: (id) =>
                  BibleMessage.SetStudyStart({ index: Number(id) }),
              }),
            ),
          insetHairline(h),
          h.view
            .style({
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 16,
              minHeight: 52,
            })
            .children(
              text(h, "Last verse", type.body, theme.ink),
              nativeButtons(h, {
                id: "study-last-verse",
                look: "text",
                items: [
                  {
                    id: "last",
                    title: endVerse !== undefined ? endVerse.label : "",
                    label: "Last verse",
                    menu: [
                      {
                        items: endOptions.map((verse, offset) => ({
                          id: String(startIdx + offset),
                          title: verse.label,
                          checked: startIdx + offset === endIdx,
                        })),
                      },
                    ],
                  },
                ],
                onSelect: (id) =>
                  BibleMessage.SetStudyEnd({ index: Number(id) }),
              }),
            ),
          insetHairline(h),
          h.view.style({ padding: 16, gap: 10 }).children(
            filledButton(h, {
              label: model.studyStarting
                ? "Starting the study…"
                : "Start study",
              onPress: BibleMessage.StartNewStudy(),
              disabled: model.studyStarting,
            }),
            model.studyStartProblem !== null &&
              problem(h, model.studyStartProblem),
          ),
        ),
      text(
        h,
        "A study reads the World English Bible, even when you read another edition. Each new study can cost money.",
        { ...type.footnote, paddingHorizontal: 16 },
        theme.muted,
      ),
    ),

    h.view.style({ gap: 8 }).children(
      title(h, "Saved studies", { ...type.headline, paddingHorizontal: 16 }),
      model.studyListLoading &&
        passage.studies.length === 0 &&
        model.studyListProblem === null &&
        loading(h, "Loading saved studies…"),
      model.studyListProblem !== null &&
        problem(h, model.studyListProblem, {
          onPress: BibleMessage.RefreshStudies(),
        }),
      !model.studyListLoading &&
        model.studyListProblem === null &&
        passage.studies.length === 0 &&
        surfaceCard(h, "study-empty-card").children(
          h.view
            .style({ padding: 16 })
            .children(
              text(
                h,
                "No deep studies for this passage yet.",
                type.body,
                theme.muted,
              ),
            ),
        ),
      passage.studies.length > 0 &&
        group(h, {
          id: "saved-studies-group",
          footer: "Opening a saved study does not run it again.",
          rows: passage.studies.map((item) => ({
            id: item.studyId,
            title:
              parseReferenceFromKey(item.selection.referenceKey) ??
              item.selection.referenceKey,
            detail: studyNote(
              item.publishedRunId !== null,
              item.activeRunId !== null,
            ),
            onPress: BibleMessage.OpenStudy({ studyId: item.studyId }),
          })),
        }),
      textButton(h, {
        label: "How Deep study works",
        onPress: BibleMessage.OpenStudyHelp(),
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
      ? original.occurrences.filter((occ) =>
          selectedWord.strongs.includes(occ.id),
        )
      : [];
  const readingStyle = { fontFamily: serif, fontSize: 17, lineHeight: 25 };

  return h.view.style({ gap: 24 }).children(
    h.view.style({ gap: 12 }).children(
      sectionLabel(h, "English meaning"),
      quickWords.length > 0 &&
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
      field(h, {
        id: "word-study-english",
        label: "English word",
        value: model.wordInput,
        placeholder: "One word from the verse",
        editable: !model.wordLoading,
        onSubmit: BibleMessage.DefineWord({ word: model.wordInput }),
        onInput: (value) => BibleMessage.WordInputChanged({ value }),
      }),
      quietButton(h, {
        label: model.wordLoading ? "Looking up the word…" : "Define",
        onPress: BibleMessage.DefineWord({ word: model.wordInput.trim() }),
        disabled: model.wordLoading || model.wordInput.trim().length === 0,
      }),
      model.wordProblem !== null &&
        problem(h, model.wordProblem, {
          onPress: BibleMessage.DefineWord({ word: model.wordInput.trim() }),
        }),
      model.wordResult !== null &&
        model.wordResult.entries.length === 0 &&
        text(
          h,
          `No English dictionary entry was found for “${model.wordResult.word}”.`,
          type.body,
          theme.ink,
        ),
      model.wordResult !== null &&
        model.wordResult.entries.length > 0 &&
        h.view.style({ gap: 12 }).children(
          ...model.wordResult.entries.map((entry, entryIdx) =>
            h.view
              .key(`eng-entry-${entryIdx}`)
              .style({ gap: 10, paddingVertical: 4 })
              .children(
                entry.phonetic.length > 0 &&
                  text(h, entry.phonetic, type.body, theme.muted),
                ...entry.meanings.map((meaning, mIdx) =>
                  h.view
                    .key(`eng-meaning-${entryIdx}-${mIdx}`)
                    .style({ gap: 6 })
                    .children(
                      text(
                        h,
                        meaning.partOfSpeech,
                        { ...type.subheadline, fontWeight: "500" },
                        theme.ink,
                      ),
                      ...meaning.definitions.map((def, dIdx) =>
                        text(h, def, readingStyle, theme.ink).key(
                          `eng-def-${entryIdx}-${mIdx}-${dIdx}`,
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
                text(
                  h,
                  "General meanings. They are not checked against this verse or its original language.",
                  type.footnote,
                  theme.muted,
                ),
              ),
          ),
        ),
      text(
        h,
        "An English dictionary meaning does not say which Greek or Hebrew word it translates.",
        type.footnote,
        theme.muted,
      ),
    ),

    hairline(h),

    h.view.style({ gap: 12 }).children(
      sectionLabel(h, "Original words"),
      field(h, {
        id: "word-study-reference",
        label: "Verse",
        value: model.originalRefInput,
        placeholder: "John 3:16",
        editable: !model.originalLoading,
        onSubmit: BibleMessage.LoadOriginalWords({
          reference: model.originalRefInput,
        }),
        onInput: (value) => BibleMessage.OriginalRefChanged({ value }),
      }),
      quietButton(h, {
        label: model.originalLoading
          ? "Loading original words…"
          : "Load original words",
        onPress: BibleMessage.LoadOriginalWords({
          reference: model.originalRefInput.trim(),
        }),
        disabled:
          model.originalLoading || model.originalRefInput.trim().length === 0,
      }),
      model.originalProblem !== null &&
        problem(h, model.originalProblem, {
          onPress: BibleMessage.LoadOriginalWords({
            reference: model.originalRefInput.trim(),
          }),
        }),
      original !== null &&
        h.view.style({ gap: 14 }).children(
          h.view
            .style({ gap: 4 })
            .children(
              title(
                h,
                `${original.reference} (${original.language})`,
                type.rowTitle,
              ),
              text(h, original.edition, type.footnote, theme.muted),
            ),
          ...original.notices.map((notice, idx) =>
            text(h, notice, type.footnote, theme.muted).key(
              `word-notice-${idx}`,
            ),
          ),
          original.words.length === 0 &&
            text(
              h,
              "No original words were returned for this verse.",
              type.subheadline,
              theme.muted,
            ),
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
            h.view
              .style({
                gap: 8,
                paddingLeft: 14,
                borderLeftWidth: 2,
                borderLeftColor: theme.rule,
              })
              .children(
                title(h, selectedWord.surface, type.title2),
                selectedWord.lemma.length > 0 &&
                  text(
                    h,
                    `Lemma: ${selectedWord.lemma}`,
                    type.footnote,
                    theme.muted,
                  ),
                selectedWord.strongs.length > 0 &&
                  text(
                    h,
                    `Strong’s: ${selectedWord.strongs.join(", ")}`,
                    type.footnote,
                    theme.muted,
                  ),
                selectedWord.morphology.length > 0 &&
                  text(
                    h,
                    `Morphology: ${selectedWord.morphology.join(", ")}`,
                    type.footnote,
                    theme.muted,
                  ),
                matchingEntries.length === 0 &&
                  text(
                    h,
                    "No Strong’s dictionary entry is listed for this word.",
                    type.footnote,
                    theme.muted,
                  ),
                ...matchingEntries.map((entry) =>
                  h.view
                    .key(`strongs-${entry.id}`)
                    .style({ gap: 4 })
                    .children(
                      text(
                        h,
                        `${entry.id} · ${entry.lemma}${entry.transliteration.length > 0 ? ` (${entry.transliteration})` : ""}`,
                        type.footnote,
                        theme.muted,
                      ),
                      text(h, entry.definition, readingStyle, theme.ink),
                    ),
                ),
                ...matchingOccurrences.map((occ) =>
                  text(
                    h,
                    occ.references.length > 0
                      ? `Other occurrences of ${occ.id} in this book: ${occ.references.join(", ")}`
                      : `No other occurrences of ${occ.id} in this book.`,
                    type.footnote,
                    theme.muted,
                  ).key(`occ-${occ.id}`),
                ),
                filledButton(h, {
                  label: model.explainLoading
                    ? "Explaining word…"
                    : "Explain in context",
                  onPress: BibleMessage.ExplainSelectedWord(),
                  disabled: model.explainLoading,
                }),
                model.explainProblem !== null &&
                  problem(h, model.explainProblem, {
                    onPress: BibleMessage.ExplainSelectedWord(),
                  }),
                model.explainResult !== null &&
                  model.explainResult.wordIndex ===
                    model.selectedOriginalIndex &&
                  model.explainResult.reference === original.reference &&
                  h.view
                    .style({ gap: 4 })
                    .children(
                      sectionLabel(h, "Contextual explanation"),
                      text(
                        h,
                        model.explainResult.explanation,
                        readingStyle,
                        theme.ink,
                      ),
                    ),
              ),
          original.sources.length > 0 &&
            h.view
              .style({ gap: 4 })
              .children(
                sectionLabel(h, "Sources"),
                ...original.sources.map((src, idx) =>
                  text(
                    h,
                    `${src.title} (${src.license}): ${src.attribution}`,
                    type.footnote,
                    theme.muted,
                  ).key(`orig-src-${idx}`),
                ),
              ),
        ),
    ),
  );
}

function menuSections(model: BibleModel): ReadonlyArray<MenuSection> {
  const sections: Array<MenuSection> = [];
  if (model.tab === "read" && model.passage !== null) {
    const nav = adjacentChapters(model.passage.reference);
    sections.push({
      items: [
        {
          id: "prev-chapter",
          title:
            nav.previous !== null
              ? `Previous (${nav.previous})`
              : "Previous chapter",
          symbol: "chevron.backward",
          disabled: model.readingLoading || nav.previous === null,
        },
        {
          id: "next-chapter",
          title: nav.next !== null ? `Next (${nav.next})` : "Next chapter",
          symbol: "chevron.forward",
          disabled: model.readingLoading || nav.next === null,
        },
      ],
    });
  }
  if (model.tab === "kept") {
    sections.push({
      items: [
        {
          id: "refresh-kept",
          title: "Refresh",
          symbol: "arrow.clockwise",
          disabled: model.keptLoading,
        },
      ],
    });
  }
  if (model.tab === "study" && model.activeStudyId === null) {
    sections.push({
      items: [
        {
          id: "refresh-studies",
          title: "Refresh",
          symbol: "arrow.clockwise",
          disabled: model.studyListLoading,
        },
      ],
    });
  }
  sections.push({
    items: [
      ...(model.tab !== "browse"
        ? [{ id: "browse", title: "Bible editions", symbol: "book.closed" }]
        : []),
      {
        id: "books",
        title: "Books and chapters",
        symbol: "books.vertical",
        checked: model.tab === "books",
      },
      ...(model.passage !== null
        ? [
            {
              id: "read",
              title: model.passage.reference,
              symbol: "book.pages",
              checked: model.tab === "read",
            },
          ]
        : []),
      {
        id: "kept",
        title: "Kept passages",
        symbol: "bookmark",
        checked: model.tab === "kept",
      },
      {
        id: "study",
        title: "Deep study",
        symbol: "text.magnifyingglass",
        checked: model.tab === "study",
      },
      {
        id: "words",
        title: "Word study",
        symbol: "character.book.closed",
        checked: model.tab === "words",
      },
    ],
  });
  return sections;
}

function screenTitle(model: BibleModel): string {
  switch (model.tab) {
    case "browse":
      return "Bible";
    case "books":
      return "Books and chapters";
    case "read":
      return model.passage?.reference ?? "Bible";
    case "kept":
      return "Kept passages";
    case "study": {
      const refKey = model.studyBundle?.detail.selection.referenceKey;
      if (model.activeStudyId !== null && refKey !== undefined) {
        return parseReferenceFromKey(refKey) ?? refKey;
      }
      return "Deep study";
    }
    case "words": {
      const word = model.wordInput.trim();
      return word.length > 0 ? `Word study · ${word}` : "Word study";
    }
  }
}

export function renderBibleView(
  h: Native.H<BibleMessage>,
  canGoBack: boolean,
  model: BibleModel,
) {
  const ready =
    model.status === "signed_in" &&
    !model.setupLoading &&
    model.setupProblem === null &&
    model.bibleEnabled;

  return edgeScreen(h).children(
    topBar(h, {
      title: screenTitle(model),
      ...(canGoBack || model.tab !== "browse"
        ? { back: BibleMessage.Back() }
        : {}),
      ...(ready
        ? {
            trailing: [
              {
                id: "bible-menu",
                symbol: "ellipsis",
                label: "More",
                menu: menuSections(model),
              },
            ],
            onSelect: (item) => BibleMessage.MenuChosen({ item }),
          }
        : {}),
    }),
    screenScroll(h)
      .prop("contentContainerStyle", {
        paddingHorizontal: model.tab === "read" ? 24 : 16,
        paddingTop: model.tab === "browse" ? 36 : 6,
        paddingBottom: tabBarClearance,
        gap: 20,
      })
      .children(
        model.status === null && loading(h, "Loading Bibles…"),
        model.status === "no_server" &&
          emptyState(h, {
            symbol: "book.closed",
            title: "Connect your account to read the Bible",
            action: {
              label: "Connect your account",
              onPress: BibleMessage.OpenServer(),
            },
          }),
        model.status === "signed_out" &&
          emptyState(h, {
            symbol: "book.closed",
            title: "Sign in to read the Bible",
            action: {
              label: "Sign in",
              onPress: BibleMessage.OpenSignIn(),
            },
          }),
        model.status === "offline" &&
          problem(h, "Could not reach your server. Check your connection.", {
            onPress: BibleMessage.RetryStart(),
          }),
        model.status === "signed_in" &&
          model.setupLoading &&
          loading(h, "Loading Bibles…"),
        model.status === "signed_in" &&
          !model.setupLoading &&
          model.setupProblem !== null &&
          problem(h, model.setupProblem, {
            onPress: BibleMessage.RetryStart(),
          }),
        model.status === "signed_in" &&
          !model.setupLoading &&
          model.setupProblem === null &&
          !model.bibleEnabled &&
          group(h, {
            id: "bible-enable-group",
            rows: [
              {
                id: "enable-bible",
                title: model.enablingBible
                  ? "Turning on…"
                  : "Enable Bible reading",
                onPress: BibleMessage.EnableBible(),
              },
              {
                id: "open-settings",
                title: "Enable Bible reading in Settings",
                onPress: BibleMessage.OpenSettings(),
              },
            ],
          }),
        ready && model.tab === "browse" && renderShelf(h, model),
        ready && model.tab === "books" && renderBooks(h, model),
        ready && model.tab === "read" && renderRead(h, model),
        ready && model.tab === "kept" && renderKept(h, model),
        ready && model.tab === "study" && renderStudy(h, model),
        ready && model.tab === "words" && renderWords(h, model),
      ),
    model.selectedEvidenceId !== null &&
      sheet(h, {
        title: "Source excerpt",
        onClose: BibleMessage.CloseEvidence(),
        children: [
          model.evidenceLoading && loading(h, "Loading source…"),
          model.evidenceProblem !== null &&
            problem(h, model.evidenceProblem, {
              onPress: BibleMessage.OpenEvidence({
                evidenceId: model.selectedEvidenceId,
              }),
            }),
          model.loadedEvidence !== null &&
            h.view
              .style({ gap: 10 })
              .children(
                text(
                  h,
                  `${model.loadedEvidence.source.title} · ${model.loadedEvidence.locator}`,
                  type.footnote,
                  theme.muted,
                ),
                text(
                  h,
                  model.loadedEvidence.excerpt,
                  { fontFamily: serif, fontSize: 17, lineHeight: 25 },
                  theme.ink,
                ),
                text(
                  h,
                  model.loadedEvidence.source.attribution,
                  type.footnote,
                  theme.muted,
                ),
                text(
                  h,
                  `License: ${model.loadedEvidence.source.rights}`,
                  type.footnote,
                  theme.muted,
                ),
                ...model.loadedEvidence.limitations.map((limit, idx) =>
                  text(h, limit, type.footnote, theme.muted).key(
                    `ev-limit-${idx}`,
                  ),
                ),
              ),
        ],
      }),
  );
}
