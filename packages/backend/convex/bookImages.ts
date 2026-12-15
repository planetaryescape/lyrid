import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { liveImport } from "./documentImports";
import { internalMutation, type MutationCtx } from "./functions";
import { storedSha256AsHex } from "./lib/uploadFingerprint";

export const DISCARD_IMAGES_BATCH_SIZE = 50;

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

async function pendingBookImport(
  ctx: MutationCtx,
  importId: Id<"documentImports">,
  articleId: Id<"articles">,
) {
  const row = await liveImport(ctx, importId);
  const article = await ctx.db.get(articleId);
  if (
    !row ||
    row.partialArticleId !== articleId ||
    article?.userId !== row.userId ||
    article.extractionStatus !== "pending"
  )
    return null;
  return row;
}

export const adopt = internalMutation({
  args: {
    importId: v.id("documentImports"),
    articleId: v.id("articles"),
    href: v.string(),
    sha256: v.string(),
    contentType: v.string(),
  },
  handler: async (ctx, args) => {
    const row = await pendingBookImport(ctx, args.importId, args.articleId);
    if (!row || !IMAGE_TYPES.includes(args.contentType))
      return { ok: false as const, url: null };
    const twin = await ctx.db
      .query("bookImages")
      .withIndex("by_sha256", (q) => q.eq("sha256", args.sha256))
      .first();
    const kept = twin && (await ctx.db.system.get(twin.storageId));
    if (!twin || kept?.contentType !== args.contentType)
      return { ok: true as const, url: null };
    await ctx.db.insert("bookImages", {
      userId: row.userId,
      articleId: args.articleId,
      storageId: twin.storageId,
      href: args.href,
      sha256: args.sha256,
    });
    const url = await ctx.storage.getUrl(twin.storageId);
    return url ? { ok: true as const, url } : { ok: false as const, url: null };
  },
});

export const register = internalMutation({
  args: {
    importId: v.id("documentImports"),
    articleId: v.id("articles"),
    storageId: v.id("_storage"),
    href: v.string(),
  },
  handler: async (ctx, args) => {
    const row = await pendingBookImport(ctx, args.importId, args.articleId);
    if (!row) return null;
    const existing = await ctx.db
      .query("bookImages")
      .withIndex("by_storageId", (q) => q.eq("storageId", args.storageId))
      .first();
    const upload = await ctx.db
      .query("documentImports")
      .withIndex("by_storageId", (q) => q.eq("storageId", args.storageId))
      .first();
    const file = await ctx.db.system.get(args.storageId);
    if (
      existing ||
      upload ||
      !file ||
      (file.contentType !== undefined &&
        !IMAGE_TYPES.includes(file.contentType))
    )
      return null;
    const sha256 = storedSha256AsHex(file.sha256) ?? undefined;
    const twin =
      sha256 === undefined
        ? null
        : await ctx.db
            .query("bookImages")
            .withIndex("by_sha256", (q) => q.eq("sha256", sha256))
            .first();
    const kept = twin && (await ctx.db.system.get(twin.storageId));
    const storageId =
      twin && kept?.contentType === file.contentType
        ? twin.storageId
        : args.storageId;
    await ctx.db.insert("bookImages", {
      userId: row.userId,
      articleId: args.articleId,
      storageId,
      href: args.href,
      sha256,
    });
    const url = await ctx.storage.getUrl(storageId);
    return url ? { url, adopted: storageId !== args.storageId } : null;
  },
});

export async function discardImages(
  ctx: MutationCtx,
  userId: string,
  articleId?: Id<"articles">,
) {
  const images = await ctx.db
    .query("bookImages")
    .withIndex("by_userId_and_articleId", (q) =>
      articleId === undefined
        ? q.eq("userId", userId)
        : q.eq("userId", userId).eq("articleId", articleId),
    )
    .take(DISCARD_IMAGES_BATCH_SIZE);
  for (const image of images) {
    await ctx.db.delete(image._id);
    const held = await ctx.db
      .query("bookImages")
      .withIndex("by_storageId", (q) => q.eq("storageId", image.storageId))
      .first();
    if (!held && (await ctx.db.system.get(image.storageId)))
      await ctx.storage.delete(image.storageId);
  }
  return images.length;
}

export async function purgeImages(ctx: MutationCtx, userId: string) {
  return discardImages(ctx, userId);
}

export const discard = internalMutation({
  args: { userId: v.string(), articleId: v.id("articles") },
  handler: async (ctx, args) => {
    if (await ctx.db.get(args.articleId)) return;
    const count = await discardImages(ctx, args.userId, args.articleId);
    if (count === DISCARD_IMAGES_BATCH_SIZE)
      await ctx.scheduler.runAfter(0, internal.bookImages.discard, args);
  },
});
