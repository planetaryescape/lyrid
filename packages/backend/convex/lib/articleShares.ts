import { defineTable } from "convex/server";
import { type Infer, v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { hasText, withText } from "./sharedText";
import { metadataLibraryActive } from "./shelfCounts";

export const shareLevel = v.union(
  v.literal("everything"),
  v.literal("margin"),
  v.literal("text"),
);
export type ShareLevel = Infer<typeof shareLevel>;

export const articleShares = defineTable({
  userId: v.string(),
  articleId: v.id("articles"),
  level: shareLevel,
  token: v.string(),
  createdAt: v.number(),
})
  .index("by_token", ["token"])
  .index("by_articleId_and_level", ["articleId", "level"])
  .index("by_userId", ["userId"]);

type ReadCtx = Pick<QueryCtx, "db">;

export const canShare = (article: Doc<"articles">) =>
  article.bible === undefined &&
  article.bookUnitCount === undefined &&
  hasText(article);

export async function openShare(ctx: ReadCtx, token: string) {
  const share = await ctx.db
    .query("articleShares")
    .withIndex("by_token", (q) => q.eq("token", token))
    .unique();
  if (!share || !(await metadataLibraryActive(ctx, share.userId))) return null;
  const article = await ctx.db.get("articles", share.articleId);
  if (article?.userId !== share.userId || !canShare(article)) return null;
  return { share, article };
}

export async function openSharedText(ctx: ReadCtx, token: string) {
  const opened = await openShare(ctx, token);
  return opened && { ...opened, article: await withText(ctx, opened.article) };
}

export async function discardArticleShares(
  ctx: MutationCtx,
  articleId: Id<"articles">,
) {
  const shares = await ctx.db
    .query("articleShares")
    .withIndex("by_articleId_and_level", (q) => q.eq("articleId", articleId))
    .collect();
  for (const share of shares) await ctx.db.delete("articleShares", share._id);
}

export async function purgeArticleShares(ctx: MutationCtx, userId: string) {
  const shares = await ctx.db
    .query("articleShares")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .take(100);
  for (const share of shares) await ctx.db.delete("articleShares", share._id);
  return shares.length;
}

const PERSONAL_PARAMETER =
  /^(utm_.*|fbclid|gclid|msclkid|yclid|mc_.*|igshid|mkt_tok|_hs.*|ref_src|ref_url|.*(token|auth|session|secret|signature|jwt|email|password|api_?key).*|sig|key|uid|user|user_?id|subscriber.*)$/i;

export function publicAddress(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.username = "";
  url.password = "";
  url.hash = "";
  for (const name of [...url.searchParams.keys()])
    if (PERSONAL_PARAMETER.test(name)) url.searchParams.delete(name);
  return url.href;
}

export const withoutLibraryLinks = (text: string) =>
  text.replace(/\[([^\]\n]+)\]\(\/read\/[^)\s]*\)/g, "$1");
