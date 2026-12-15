"use node";

// Vector search only runs in actions, so the embedding signal for the idea
// graph is fetched here and handed back to the graph query as keys (which that
// query re-checks as the reader's own).
import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { action } from "../functions";
import type { Graph, GraphBundle, NodeDetail } from "../ideaGraph";
import {
  MAX_IDEA_KEY_LENGTH,
  nodeKey,
  SIMILARITY_FLOOR,
} from "../lib/ideaGraph";

const LIMITS = { notes: 6, highlights: 6, answers: 4, vault: 8 } as const;
const RETURNED = 12;
export const MAX_WARM_TARGETS = 6;

export interface SimilarHit {
  key: string;
  via?: string;
}

export interface WarmedLeaf {
  key: string;
  via?: string;
  revision: string | null;
  graph: Graph;
  detail: NodeDetail;
  hints: SimilarHit[];
}

async function findSimilarFor(
  ctx: ActionCtx,
  userId: string,
  key: string,
  via?: string,
): Promise<SimilarHit[]> {
  const vector: number[] | null = await ctx.runQuery(
    internal.ideaGraph.embeddingOf,
    { userId, key, via },
  );
  if (!vector) return [];
  const [notes, marks, answers, vault] = await Promise.all([
    ctx.vectorSearch("userNotes", "by_embedding", {
      vector,
      limit: LIMITS.notes,
      filter: (q) => q.eq("userId", userId),
    }),
    ctx.vectorSearch("highlights", "by_embedding", {
      vector,
      limit: LIMITS.highlights,
      filter: (q) => q.eq("userId", userId),
    }),
    ctx.vectorSearch("companionThreads", "by_embedding", {
      vector,
      limit: LIMITS.answers,
      filter: (q) => q.eq("userId", userId),
    }),
    ctx.vectorSearch("noteChunks", "by_embedding", {
      vector,
      limit: LIMITS.vault,
      filter: (q) => q.eq("userId", userId),
    }),
  ]);
  const files: Record<string, string> = await ctx.runQuery(
    internal.ideaGraph.vaultFiles,
    { userId, chunkIds: vault.map((hit) => hit._id) },
  );
  const hits: { key: string; via?: string; score: number }[] = [
    ...notes.map((hit) => ({
      key: nodeKey("note", hit._id),
      score: hit._score,
    })),
    ...marks.map((hit) => ({
      key: nodeKey("highlight", hit._id),
      score: hit._score,
    })),
    ...answers.map((hit) => ({
      key: nodeKey("answer", hit._id),
      score: hit._score,
    })),
    ...vault.flatMap((hit) =>
      files[hit._id]
        ? [
            {
              key: nodeKey("vault", files[hit._id]),
              via: hit._id as string,
              score: hit._score,
            },
          ]
        : [],
    ),
  ];
  return hits
    .filter((hit) => hit.key !== key && hit.score >= SIMILARITY_FLOOR)
    .sort((a, b) => b.score - a.score)
    .filter((hit, i, all) => all.findIndex((h) => h.key === hit.key) === i)
    .slice(0, RETURNED)
    .map(({ key: hitKey, via: hitVia }) => ({ key: hitKey, via: hitVia }));
}

export const similar = action({
  args: { key: v.string(), via: v.optional(v.string()) },
  handler: async (ctx, args): Promise<SimilarHit[]> =>
    findSimilarFor(ctx, ctx.readerId, args.key, args.via),
});

export const warm = action({
  args: {
    targets: v.array(
      v.object({ key: v.string(), via: v.optional(v.string()) }),
    ),
  },
  handler: async (ctx, args): Promise<WarmedLeaf[]> => {
    const seen = new Set<string>();
    const targets: { key: string; via?: string }[] = [];
    for (const target of args.targets) {
      if (
        target.key.length === 0 ||
        target.key.length > MAX_IDEA_KEY_LENGTH ||
        (target.via !== undefined && target.via.length > MAX_IDEA_KEY_LENGTH)
      ) {
        continue;
      }
      const dedupeKey = `${target.key}:${target.via ?? ""}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      targets.push({ key: target.key, via: target.via });
      if (targets.length >= MAX_WARM_TARGETS) break;
    }
    if (targets.length === 0) return [];

    const results = await Promise.all(
      targets.map(async (target): Promise<WarmedLeaf | null> => {
        try {
          const hints = await findSimilarFor(
            ctx,
            ctx.readerId,
            target.key,
            target.via,
          );
          const bundled: GraphBundle | null = await ctx.runQuery(
            internal.ideaGraph.bundle,
            {
              userId: ctx.readerId,
              centre: target.key,
              centreVia: target.via,
              similar: hints,
            },
          );
          if (!bundled) return null;
          return {
            key: target.key,
            via: target.via,
            revision: bundled.revision,
            graph: bundled.graph,
            detail: bundled.detail,
            hints,
          };
        } catch {
          return null;
        }
      }),
    );
    return results.filter((entry): entry is WarmedLeaf => entry !== null);
  },
});
