import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import {
  type CommentaryMargin,
  type CommentaryPart,
  materialFor,
} from "../convex/lib/sharedCommentary";
import type { readerTest } from "./owner";

type Test = Pick<ReturnType<typeof readerTest>, "run" | "mutation">;

export async function storeCommentary(
  t: Test,
  input: {
    articleId: Id<"articles">;
    part: CommentaryPart;
    margin?: Partial<CommentaryMargin>;
    rank?: number;
    model?: string;
  },
) {
  return t.run(async (ctx) => {
    const article = await ctx.db.get("articles", input.articleId);
    const found = article && (await materialFor(ctx, article, input.part));
    if (!found) throw new Error("There is no text to write commentary on");
    return ctx.db.insert("sharedCommentaries", {
      source: found.source,
      address: found.address ?? undefined,
      run: 1,
      version: 1,
      rank: input.rank ?? 1,
      promptVersion: 1,
      publishedAt: Date.now(),
      model: input.model ?? "openrouter:anthropic/claude-haiku-5.5",
      margin: { notes: [], tags: [], ...input.margin },
    });
  });
}

export async function placeCommentary(
  t: Test,
  input: Parameters<typeof storeCommentary>[1] & { userId: string },
) {
  await storeCommentary(t, input);
  return t.mutation(internal.sharedCommentary.place, {
    userId: input.userId,
    articleId: input.articleId,
    part: input.part,
  });
}
