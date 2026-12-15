import { defineTable } from "convex/server";
import { v } from "convex/values";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { sha256Hex } from "./tokens";

export const EMBEDDING_DIM = 1536;

export const sharedEmbeddings = defineTable({
  key: v.string(),
  model: v.string(),
  embedding: v.array(v.float64()),
  createdAt: v.number(),
}).index("by_key_and_model", ["key", "model"]);

export const sharedNarrations = defineTable({
  key: v.string(),
  version: v.string(),
  text: v.string(),
  createdAt: v.number(),
}).index("by_key_and_version", ["key", "version"]);

type ReadDb = Pick<QueryCtx, "db">;
type WriteDb = Pick<MutationCtx, "db">;

export const validSharedEmbedding = (embedding: readonly number[]): boolean =>
  embedding.length === EMBEDDING_DIM && embedding.every(Number.isFinite);

export const embeddingKey = (text: string): Promise<string> => sha256Hex(text);

export const narrationKey = (
  source: string,
  kind: string,
  lang?: string,
): Promise<string> => sha256Hex(JSON.stringify([source, kind, lang ?? ""]));

export async function findSharedEmbedding(
  ctx: ReadDb,
  text: string,
  model: string,
): Promise<number[] | null> {
  const key = await embeddingKey(text);
  const row = await ctx.db
    .query("sharedEmbeddings")
    .withIndex("by_key_and_model", (q) => q.eq("key", key).eq("model", model))
    .first();
  return row ? row.embedding : null;
}

export async function saveSharedEmbedding(
  ctx: WriteDb,
  text: string,
  model: string,
  embedding: number[],
): Promise<void> {
  if (!validSharedEmbedding(embedding)) return;
  const key = await embeddingKey(text);
  const existing = await ctx.db
    .query("sharedEmbeddings")
    .withIndex("by_key_and_model", (q) => q.eq("key", key).eq("model", model))
    .first();
  if (existing) return;
  await ctx.db.insert("sharedEmbeddings", {
    key,
    model,
    embedding,
    createdAt: Date.now(),
  });
}
