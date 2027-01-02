import { Effect, Schema } from "effect";
import { AccountApi } from "../../account/AccountApi";
import { AppRoute, passageSearch } from "../../app/Routes";

export const ArticlePassage = Schema.Struct({
  articleId: Schema.String,
  ...passageSearch,
});

const spot = {
  articleId: Schema.String,
  unitIndex: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  paragraphIndex: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
};
const Answer = Schema.NullOr(
  Schema.Struct({ ...spot, selection: Schema.String }),
);
const Note = Schema.NullOr(Schema.Struct(spot));
const Marks = Schema.Array(
  Schema.Struct({ ...spot, _id: Schema.String, text: Schema.String }),
);

const where = (found: {
  readonly unitIndex?: number | null;
  readonly paragraphIndex?: number | null;
}) => ({
  ...(typeof found.unitIndex === "number" ? { unit: found.unitIndex } : {}),
  ...(typeof found.paragraphIndex === "number"
    ? { paragraph: found.paragraphIndex }
    : {}),
});

export const findPassage = (idea: {
  readonly key: string;
  readonly kind: string;
  readonly articleId: string;
  readonly quote: string | null;
}) =>
  Effect.gen(function* () {
    const api = yield* AccountApi;
    const { articleId } = idea;
    const id = idea.key.slice(idea.kind.length + 1);
    if (idea.kind === "answer") {
      const answer = yield* api.query(
        "companionThreads:getBody",
        { threadId: id },
        Answer,
      );
      if (answer?.articleId === articleId) {
        return {
          articleId,
          quote: answer.selection,
          answer: id,
          ...where(answer),
        };
      }
    }
    if (idea.kind === "note") {
      const note = yield* api.query(
        "userNotes:getPreviewById",
        { noteId: id },
        Note,
      );
      if (note?.articleId === articleId) {
        return {
          articleId,
          quote: idea.quote ?? "",
          note: id,
          ...where(note),
        };
      }
    }
    if (idea.kind === "highlight") {
      const marks = yield* api.query(
        "highlights:listByArticle",
        { articleId },
        Marks,
      );
      const mark = marks.find((item) => item._id === id);
      if (mark !== undefined) {
        return { articleId, quote: mark.text, ...where(mark) };
      }
    }
    return { articleId };
  }).pipe(Effect.orElseSucceed(() => ({ articleId: idea.articleId })));

export const articleRoute = ({
  articleId,
  ...search
}: typeof ArticlePassage.Type) =>
  AppRoute.Article({ params: { articleId }, search });
