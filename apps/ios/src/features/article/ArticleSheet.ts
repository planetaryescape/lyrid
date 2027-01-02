import type { Native } from "@effect/ui-native";
import { Switch } from "@effect/ui-native/kit";
import { problem, screenScroll, text } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { formatAnswerText } from "../ask/AskTransport";
import type { Answer, LoadedArticle } from "./ArticleData";
import { ArticleDefine } from "./ArticleDefine";
import type { TextBlock } from "./ArticleContent";
import { Message } from "./ArticleMessage";
import { action, card, cardHeader, panel } from "./ArticlePanel";
import { highlightsOn, notesOn, remarksOn, underlinesOn } from "./ArticlePlace";
import { ownNote, remarkNote } from "./ArticleRows";

const titles = {
  explain: "Explain",
  simplify: "Simplify",
  define: "Define",
  ask: "Ask",
};

export function passageSheet(
  h: Native.H<Message>,
  options: {
    readonly articleId: string;
    readonly defining: boolean;
    readonly article: LoadedArticle;
    readonly blocks: ReadonlyArray<TextBlock>;
    readonly canExtend: boolean;
    readonly selection: string;
    readonly draft: string;
    readonly question: string;
    readonly answers: ReadonlyArray<Answer>;
    readonly asking: boolean;
    readonly busy: boolean;
    readonly problem: string | null;
  },
) {
  const { article, blocks, busy, asking } = options;
  const last = blocks.at(-1);
  const online = !article.offline;
  const marked = blocks.every(
    (block) => highlightsOn(block, article.marks).length > 0,
  );
  const underlined = blocks.some(
    (block) => underlinesOn(block, article.marks).length > 0,
  );
  const notes = blocks.flatMap((block) => notesOn(block, article.notes));
  const remarks = blocks.flatMap((block) => remarksOn(block, article.remarks));
  const input = (
    id: string,
    label: string,
    value: string,
    onInput: (words: string) => Message,
  ) =>
    h.input
      .key(id)
      .prop("testID", id)
      .prop("value", value)
      .prop("placeholder", label)
      .prop("placeholderTextColor", theme.muted)
      .prop("multiline", true)
      .prop("accessibilityLabel", label)
      .on("input", ({ value }) => onInput(value))
      .style({ minHeight: 88, color: theme.ink, fontSize: 17 });

  return panel(h, {
    title: options.defining ? "Define" : "In the margin",
    size: "half",
    close: "Done",
    onClose: Message.Closed(),
    children: [
      screenScroll(h, { gap: 12 }).children(
        options.defining &&
          last !== undefined &&
          ArticleDefine(h, {
            key: `define-${blocks[0]?.index}`,
            props: {
              articleId: options.articleId,
              title: article.title,
              unitIndex: article.unitIndex,
              paragraphIndex: blocks[0]?.index ?? last.index,
              paragraph: options.selection,
            },
            onEmit: () => Message.FollowUp(),
          }),
        !options.defining &&
          card(h, [
            text(h, options.selection, {
              fontFamily: serif,
              fontSize: 20,
              lineHeight: 24,
              paddingVertical: 10,
            }).prop("selectable", true),
            online &&
              h.view.style({ flexDirection: "row", gap: 22 }).children(
                action(h, {
                  id: "passage-define",
                  label: titles.define,
                  onPress: Message.Define(),
                }),
                ...(["explain", "simplify"] as const).map((mode) =>
                  action(h, {
                    id: `passage-${mode}`,
                    label: titles[mode],
                    disabled: asking,
                    onPress: Message.Ask({ mode }),
                  }),
                ),
              ),
            (options.canExtend || blocks.length > 1) &&
              h.view
                .style({
                  flexDirection: "row",
                  justifyContent: "space-between",
                })
                .children(
                  options.canExtend &&
                    last !== undefined &&
                    action(h, {
                      id: "passage-extend",
                      label: "Add the next paragraph",
                      small: true,
                      onPress: Message.Extend({ through: last.index + 1 }),
                    }),
                  blocks.length > 1 &&
                    action(h, {
                      id: "passage-reset",
                      label: "Reset",
                      small: true,
                      onPress: Message.Extend({ through: null }),
                    }),
                ),
            online &&
              h.view
                .style({
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                })
                .children(
                  text(h, "Highlight paragraph"),
                  Switch(h, {
                    props: { checked: marked, disabled: busy },
                    onToggle: ({ checked }) =>
                      Message.Highlight({ on: checked }),
                  })
                    .prop("testID", "passage-highlight")
                    .prop("accessibilityLabel", "Highlight paragraph"),
                ),
            online &&
              action(h, {
                id: "passage-underline",
                label: underlined ? "Remove underline" : "Underline paragraph",
                disabled: busy,
                onPress: Message.Underline(),
              }),
            h.view
              .style({ flexDirection: "row", justifyContent: "space-between" })
              .children(
                online &&
                  action(h, {
                    id: "passage-listen",
                    label: "Listen",
                    symbol: "headphones",
                    onPress: Message.Go({ to: "listen" }),
                  }),
                action(h, {
                  id: "passage-copy",
                  label: "Copy",
                  symbol: "doc.on.doc",
                  onPress: Message.Copy({ text: options.selection }),
                }),
                action(h, {
                  id: "passage-share",
                  label: "Share…",
                  symbol: "square.and.arrow.up",
                  onPress: Message.SharePassage({ text: options.selection }),
                }),
              ),
          ]),
        ...(options.defining
          ? []
          : [
              ...options.answers.map((answer) =>
                card(h, [
                  h.view.style({ gap: 6, paddingVertical: 8 }).children(
                    text(
                      h,
                      answer.question ?? titles[answer.mode],
                      type.footnote,
                      theme.muted,
                    ),
                    text(h, formatAnswerText(answer.text), {
                      fontFamily: serif,
                      fontSize: 17,
                      lineHeight: 24,
                    }).prop("selectable", true),
                  ),
                ]),
              ),
              asking && text(h, "Thinking…", type.footnote, theme.muted),
              options.problem !== null && problem(h, options.problem),
              cardHeader(h, "Your notes"),
              card(h, [
                input("note", "Write a margin note", options.draft, (words) =>
                  Message.Typed({ words }),
                ),
                ...notes.map((note) => ownNote(h, note)),
                action(h, {
                  id: "passage-save-note",
                  label: busy ? "Saving…" : "Save note",
                  symbol: "plus",
                  disabled: busy || options.draft.trim() === "",
                  onPress: Message.SaveNote(),
                }),
              ]),
              remarks.length > 0 && cardHeader(h, "Lyrid’s notes"),
              remarks.length > 0 &&
                card(
                  h,
                  remarks.map((remark) => remarkNote(h, remark, { lines: 40 })),
                ),
              online && cardHeader(h, "Ask Lyrid"),
              online &&
                card(h, [
                  input(
                    "question",
                    "Ask about this passage",
                    options.question,
                    (question) => Message.Asking({ question }),
                  ),
                  action(h, {
                    id: "passage-ask",
                    label: "Ask",
                    disabled: asking || options.question.trim() === "",
                    onPress: Message.Ask({ mode: "ask" }),
                  }),
                ]),
            ]),
      ),
    ],
  });
}
