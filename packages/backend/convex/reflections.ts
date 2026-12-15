import { v } from "convex/values";
import { ownedArticleCard, requireArticle } from "./access";
import { setAnnotationStatus } from "./articles";
import { internalMutation, mutation, query } from "./functions";
import {
  annotationGeneration,
  annotationPublicationAllowed,
  manualState,
} from "./lib/manualAnnotations";

export const getByArticle = query({
  args: { articleId: v.id("articles") },
  handler: async (ctx, args) => {
    if (!(await ownedArticleCard(ctx, args.articleId, ctx.readerId)))
      return null;
    const reflection = await ctx.db
      .query("reflections")
      .withIndex("by_article", (q) => q.eq("articleId", args.articleId))
      .first();
    return reflection?.userId === ctx.readerId ? reflection : null;
  },
});

export const saveResponse = mutation({
  args: {
    reflectionId: v.id("reflections"),
    userResponse: v.string(),
  },
  handler: async (ctx, args) => {
    const previous = await ctx.db.get(args.reflectionId);
    if (previous?.userId !== ctx.readerId)
      throw new Error("Reflection not found");
    await requireArticle(ctx, previous.articleId, ctx.readerId);
    await ctx.db.patch(args.reflectionId, {
      userResponse: args.userResponse,
      respondedAt: previous.respondedAt ?? Date.now(),
    });
  },
});

export const insertMissing = internalMutation({
  args: {
    articleId: v.id("articles"),
    userId: v.string(),
    strongestPoint: v.string(),
    weakestAssumption: v.string(),
    credibleCounterview: v.string(),
    questionForYou: v.string(),
    generation: v.optional(annotationGeneration),
  },
  handler: async (ctx, { generation, ...args }) => {
    const article = await ctx.db.get(args.articleId);
    if (
      !article ||
      article.userId !== args.userId ||
      !(await annotationPublicationAllowed(ctx, article, generation))
    )
      return false;
    const existing = await ctx.db
      .query("reflections")
      .withIndex("by_article", (q) => q.eq("articleId", args.articleId))
      .first();
    if (!existing)
      await ctx.db.insert("reflections", { ...args, createdAt: Date.now() });
    const claim = await manualState(ctx, args.articleId);
    if (claim && generation) await ctx.db.patch(claim._id, { published: true });
    await setAnnotationStatus(ctx, args.articleId, "annotated");
    return true;
  },
});
