import type { Native } from "@effect/ui-native";
import { Pressable } from "@effect/ui-native/kit";
import { Effect, Fiber, Schema } from "effect";
import { Command } from "effect/ui";
import { AccountApi, type AccountApiError } from "../../account/AccountApi";
import { AccountSessionHost } from "../../app/AccountSessionHost";
import {
  filledButton,
  hairline,
  problem,
  symbol,
  text,
  textButton,
  title,
} from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { clipText, postSiteEndpoint } from "../ask/AskTransport";
import { Message } from "./ArticleMessage";
import { Prompts } from "./ArticlePrompts";

const RATINGS = ["Not for me", "Meh", "Fine", "Good", "Loved it"];
const TAGS = [
  "Changed my mind",
  "Learned a lot",
  "Made me think",
  "Beautifully written",
  "Useful",
  "Disagree",
  "Too long",
  "Want to reread",
];
const MOST_TAGS = 12;

export const ClosingState = Schema.Struct({
  loaded: Schema.Boolean,
  failed: Schema.Boolean,
  prompts: Schema.NullOr(Prompts),
  response: Schema.String,
  rating: Schema.NullOr(Schema.Finite),
  tags: Schema.Array(Schema.String),
  note: Schema.String,
  thinking: Schema.Boolean,
  asked: Schema.Boolean,
  answerUnsaved: Schema.Boolean,
  answerProblem: Schema.NullOr(Schema.String),
  ratingUnsaved: Schema.Boolean,
  ratingProblem: Schema.NullOr(Schema.String),
});
export type ClosingState = typeof ClosingState.Type;

export const noClosing: ClosingState = {
  loaded: false,
  failed: false,
  prompts: null,
  response: "",
  rating: null,
  tags: [],
  note: "",
  thinking: false,
  asked: false,
  answerUnsaved: false,
  answerProblem: null,
  ratingUnsaved: false,
  ratingProblem: null,
};

export function parsePrompts(reply: string): Prompts | null {
  const found = new Map<string, string>();
  for (const line of reply.split(/\r?\n/)) {
    const match =
      /^[\s*_`>\d.-]*(strongest|weakest|counterview|question)\b[^:]{0,24}:(.*)$/i.exec(
        line,
      );
    const words = match?.[2]?.replace(/\*\*|`/g, "").trim();
    if (match?.[1] && words) found.set(match[1].toLowerCase(), words);
  }
  const strongest = found.get("strongest");
  const weakest = found.get("weakest");
  const counterview = found.get("counterview");
  const question = found.get("question");
  return strongest && weakest && counterview && question
    ? {
        reflectionId: null,
        narrative: false,
        strongest,
        weakest,
        counterview,
        question,
      }
    : null;
}

const Reflected = Schema.NullOr(
  Schema.Struct({
    _id: Schema.String,
    strongestPoint: Schema.String,
    weakestAssumption: Schema.String,
    credibleCounterview: Schema.String,
    questionForYou: Schema.String,
    userResponse: Schema.optionalKey(Schema.String),
    form: Schema.optionalKey(Schema.String),
  }),
);

const Impression = Schema.NullOr(
  Schema.Struct({
    rating: Schema.optionalKey(Schema.Finite),
    tags: Schema.Array(Schema.String),
    note: Schema.optionalKey(Schema.String),
  }),
);

export class LoadClosing extends Command.Service<LoadClosing>()(
  "Article.loadClosing",
  {
    args: { articleId: Schema.String },
    success: Message.cases.ClosingLoaded,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ articleId }) =>
          Effect.all([
            api.query("reflections:getByArticle", { articleId }, Reflected),
            api.query("impressions:getByArticle", { articleId }, Impression),
          ]).pipe(
            Effect.map(([reflection, impression]) =>
              Message.ClosingLoaded({
                loaded: {
                  prompts: reflection && {
                    reflectionId: reflection._id,
                    narrative: reflection.form === "narrative",
                    strongest: reflection.strongestPoint,
                    weakest: reflection.weakestAssumption,
                    counterview: reflection.credibleCounterview,
                    question: reflection.questionForYou,
                  },
                  response: reflection?.userResponse ?? "",
                  rating: impression?.rating ?? null,
                  tags: impression?.tags ?? [],
                  note: impression?.note ?? "",
                },
              }),
            ),
            Effect.orElseSucceed(() => Message.ClosingLoaded({ loaded: null })),
          ),
    ),
  );
}

const QUESTION = `Use only the format below, with no opening line. The reader has just finished this piece. Be a critical friend. Reply with exactly these four lines, each with one or two short sentences, and nothing else:
Strongest: the strongest point it makes
Weakest: the weakest assumption it relies on
Counterview: a credible counterview
Question: one open question for the reader to answer in their own words
Never say what the reader thinks or should conclude.`;

export class SuggestPrompts extends Command.Service<SuggestPrompts>()(
  "Article.suggestPrompts",
  {
    args: {
      articleId: Schema.String,
      title: Schema.String,
      unitIndex: Schema.NullOr(Schema.Finite),
      paragraphs: Schema.Array(Schema.String),
    },
    success: Message.cases.PromptsSuggested,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const host = yield* AccountSessionHost;
      return ({ articleId, title, unitIndex, paragraphs }) =>
        postSiteEndpoint("/api/companion", {
          mode: "article",
          articleId,
          ...(unitIndex === null ? {} : { unitIndex }),
          title: clipText(title, 500),
          paragraphs,
          paragraphIndex: null,
          question: QUESTION,
          history: [],
          length: "standard",
          depth: "quick",
          web: false,
        }).pipe(
          Effect.provideService(AccountSessionHost, host),
          Effect.map((reply) =>
            Message.PromptsSuggested({ prompts: parsePrompts(reply.text) }),
          ),
          Effect.orElseSucceed(() =>
            Message.PromptsSuggested({ prompts: null }),
          ),
        );
    }),
  );
}

const kept = new Map<string, Fiber.Fiber<unknown, AccountApiError>>();

/** Outlives the screen, so leaving does not cancel the save. */
const saveLater = Effect.fnUntraced(function* (
  api: typeof AccountApi.Service,
  key: string,
  delay: number,
  write: Effect.Effect<unknown, AccountApiError>,
) {
  const writer = yield* api.account;
  const fiber = yield* Effect.uninterruptible(
    Effect.gen(function* () {
      const prior = kept.get(key);
      if (prior) yield* Fiber.interrupt(prior);
      const next = yield* Effect.sleep(delay).pipe(
        Effect.andThen(api.account),
        Effect.flatMap((now) => (now === writer ? write : Effect.void)),
        Effect.forkDetach({ uninterruptible: false }),
      );
      kept.set(key, next);
      return next;
    }),
  );
  yield* Fiber.join(fiber);
});

export class SaveAnswer extends Command.Service<SaveAnswer>()(
  "Article.saveAnswer",
  {
    args: {
      reflectionId: Schema.String,
      userResponse: Schema.String,
      delay: Schema.Finite,
    },
    success: Message.cases.ClosingSaved,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ delay, ...args }) =>
          saveLater(
            api,
            args.reflectionId,
            delay,
            api.mutation("reflections:saveResponse", args, Schema.Unknown),
          ).pipe(
            Effect.match({
              onSuccess: () =>
                Message.ClosingSaved({ target: "answer", problem: null }),
              onFailure: ({ message }) =>
                Message.ClosingSaved({ target: "answer", problem: message }),
            }),
          ),
    ),
  );
}

export class SaveRating extends Command.Service<SaveRating>()(
  "Article.saveRating",
  {
    args: {
      articleId: Schema.String,
      rating: Schema.NullOr(Schema.Finite),
      tags: Schema.Array(Schema.String),
      note: Schema.String,
      delay: Schema.Finite,
    },
    success: Message.cases.ClosingSaved,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      AccountApi,
      (api) =>
        ({ delay, tags, ...args }) =>
          saveLater(
            api,
            args.articleId,
            delay,
            api.mutation(
              "impressions:save",
              { ...args, tags: [...tags] },
              Schema.Unknown,
            ),
          ).pipe(
            Effect.match({
              onSuccess: () =>
                Message.ClosingSaved({ target: "rating", problem: null }),
              onFailure: ({ message }) =>
                Message.ClosingSaved({ target: "rating", problem: message }),
            }),
          ),
    ),
  );
}

type H = Native.H<Message>;

const heading = (h: H, words: string) =>
  title(h, words, { ...type.title2, fontFamily: serif, fontWeight: "600" });

function prompt(h: H, label: string, words: string) {
  return h.view
    .style({ gap: 4 })
    .children(
      text(h, label, { ...type.caption, fontWeight: "600" }, theme.muted),
      text(
        h,
        words,
        { fontFamily: serif, fontSize: 16, lineHeight: 22 },
        theme.muted,
      ).prop("selectable", true),
    );
}

function written(
  h: H,
  options: {
    readonly id: string;
    readonly label: string;
    readonly value: string;
    readonly onInput: (words: string) => Message;
  },
) {
  return h.input
    .key(options.id)
    .prop("testID", options.id)
    .prop("value", options.value)
    .prop("placeholder", options.label)
    .prop("placeholderTextColor", theme.muted)
    .prop("multiline", true)
    .prop("accessibilityLabel", options.label)
    .on("input", ({ value }) => options.onInput(value))
    .style({
      minHeight: 44,
      fontFamily: serif,
      fontSize: 17,
      color: theme.ink,
      borderBottomWidth: 1,
      borderColor: theme.separator,
    });
}

function choice(
  h: H,
  options: {
    readonly id: string;
    readonly label: string;
    readonly selected: boolean;
    readonly disabled?: boolean;
    readonly onPress: Message;
  },
) {
  return Pressable(h, {
    props: {
      disabled: options.disabled === true,
      pressedStyle: { opacity: 0.55 },
    },
    onPress: options.onPress,
  })
    .key(options.id)
    .prop("testID", options.id)
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", options.label)
    .prop("accessibilityState", { selected: options.selected });
}

export function closingSection(
  h: H,
  options: {
    readonly closing: ClosingState;
    readonly finished: boolean;
    readonly busy: boolean;
  },
) {
  const { closing } = options;
  const { prompts, rating, tags } = closing;
  const shown = [...TAGS, ...tags.filter((tag) => !TAGS.includes(tag))];
  return h.view.style({ gap: 34, paddingVertical: 24 }).children(
    hairline(h),
    h.view.style({ gap: 18 }).children(
      heading(h, "Before you go"),
      ...(prompts?.narrative
        ? [
            prompt(
              h,
              "A detail to notice",
              prompts.strongest || "What stood out?",
            ),
          ]
        : [
            prompt(
              h,
              "Strongest point",
              prompts?.strongest ?? "What was the strongest point?",
            ),
            prompt(
              h,
              "Weakest assumption",
              prompts?.weakest ?? "What does the argument take for granted?",
            ),
            prompt(
              h,
              "A credible counterview",
              prompts?.counterview ?? "What would a fair critic say?",
            ),
          ]),
      prompt(
        h,
        "A question for you",
        prompts?.question ?? "What would you need to see to change your mind?",
      ),
      h.view
        .style({ minHeight: 16, justifyContent: "center" })
        .children(
          closing.thinking &&
            text(h, "Thinking alongside you…", type.caption, theme.muted),
        ),
      prompts !== null &&
        prompts.reflectionId !== null &&
        written(h, {
          id: "closing-answer",
          label: "Write your answer",
          value: closing.response,
          onInput: (words) => Message.AnswerWritten({ words }),
        }),
    ),
    closing.loaded &&
      h.view.style({ gap: 12 }).children(
        heading(h, "Your impression"),
        h.view.style({ flexDirection: "row", alignItems: "center" }).children(
          ...RATINGS.map((name, at) => {
            const value = at + 1;
            const lit = value <= (rating ?? 0);
            return choice(h, {
              id: `closing-star-${value}`,
              label: `${value} ${value === 1 ? "star" : "stars"}, ${name}`,
              selected: rating === value,
              onPress: Message.Rated({ value }),
            })
              .style({
                width: 44,
                height: 44,
                alignItems: "center",
                justifyContent: "center",
              })
              .children(
                symbol(h, lit ? "star.fill" : "star", {
                  size: 20,
                  color: lit ? theme.ink : theme.muted,
                }),
              );
          }),
          rating !== null &&
            text(
              h,
              RATINGS[rating - 1] ?? "",
              { ...type.subheadline, paddingLeft: 8 },
              theme.muted,
            ),
        ),
        h.view
          .style({ flexDirection: "row", flexWrap: "wrap", gap: 8 })
          .children(
            ...shown.map((tag) => {
              const on = tags.includes(tag);
              return choice(h, {
                id: `closing-tag-${tag}`,
                label: tag,
                selected: on,
                disabled: !on && tags.length >= MOST_TAGS,
                onPress: Message.Tagged({ tag }),
              })
                .style({
                  minHeight: 36,
                  justifyContent: "center",
                  paddingHorizontal: 12,
                  borderRadius: 8,
                  backgroundColor: on ? theme.ink : theme.chip,
                })
                .children(
                  text(h, tag, type.footnote, on ? theme.page : theme.soft),
                );
            }),
          ),
        tags.length >= MOST_TAGS &&
          text(
            h,
            "That’s the most you can choose. Tap one to remove it.",
            type.footnote,
            theme.muted,
          ),
        text(h, "What stayed with you?", { ...type.headline, paddingTop: 12 }),
        written(h, {
          id: "closing-note",
          label: "In your own words",
          value: closing.note,
          onInput: (words) => Message.NoteWritten({ words }),
        }),
      ),
    closing.failed && problem(h, "Couldn’t open your rating and answer."),
    closing.failed &&
      textButton(h, { label: "Try again", onPress: Message.ReloadClosing() }),
    closing.answerProblem !== null && problem(h, closing.answerProblem),
    closing.ratingProblem !== null && problem(h, closing.ratingProblem),
    filledButton(h, {
      label: options.finished ? "Mark unread" : "Done",
      disabled: options.busy,
      onPress: Message.ToggleDone(),
    }),
  );
}
