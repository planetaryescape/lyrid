import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { type EmbeddingTarget, embedTexts } from "./embeddings";
import { MAX_TAGS_PER_ARTICLE, normaliseTag } from "./tagMatching";

export type CandidateTag = {
  name: string;
  description?: string;
  reason?: string;
};

export function resolveNotePath(
  llmPath: string | undefined,
  vaultPaths: readonly string[],
): string | undefined {
  if (!llmPath) return undefined;
  const lookup = new Map<string, string>();
  for (const fp of vaultPaths) {
    const basename = fp.split("/").pop() || fp;
    for (const name of [fp, basename, basename.replace(/\.md$/, "")]) {
      lookup.set(name, fp);
      lookup.set(name.toLowerCase(), fp);
    }
  }
  return (
    lookup.get(llmPath) ??
    lookup.get(llmPath.toLowerCase()) ??
    lookup.get(llmPath.replace(/\.md$/, "")) ??
    lookup.get(llmPath.replace(/\.md$/, "").toLowerCase()) ??
    llmPath
  );
}

export function proposedTags(
  tags: readonly CandidateTag[] | undefined,
  offeredKeys: ReadonlySet<string>,
) {
  const seen = new Set<string>();
  const kept: { name: string; description?: string; key: string }[] = [];
  for (const tag of tags ?? []) {
    const key = normaliseTag(tag.name ?? "");
    if (!key || seen.has(key)) continue;
    if (!offeredKeys.has(key) && !tag.reason?.trim()) continue;
    seen.add(key);
    kept.push({
      name: tag.name.trim(),
      description: tag.description?.trim() || undefined,
      key,
    });
    if (kept.length >= MAX_TAGS_PER_ARTICLE) break;
  }
  return kept;
}

export async function assignTags(
  ctx: ActionCtx,
  input: {
    userId: string;
    articleId: Id<"articles">;
    tags: readonly CandidateTag[] | undefined;
    vocabulary: { key: string; aliases: string[] }[];
    embedder: EmbeddingTarget | null;
    generation?: { run: number };
    sharedPersonalise?: boolean;
    expectedManualRun?: number;
  },
) {
  try {
    const offeredKeys = new Set(
      input.vocabulary.flatMap((tag) => [tag.key, ...tag.aliases]),
    );
    const proposals = proposedTags(input.tags, offeredKeys);
    const unknown = proposals.filter((p) => !offeredKeys.has(p.key));
    const vectors =
      input.embedder && unknown.length
        ? await embedTexts(
            input.embedder,
            unknown.map((p) =>
              p.description ? `${p.name}: ${p.description}` : p.name,
            ),
          )
        : [];
    await ctx.runMutation(internal.tags.assign, {
      userId: input.userId,
      articleId: input.articleId,
      generation: input.generation,
      sharedPersonalise: input.sharedPersonalise,
      expectedManualRun: input.expectedManualRun,
      proposals: proposals.map((p) => {
        const at = unknown.indexOf(p);
        return {
          name: p.name,
          description: p.description,
          embedding: at === -1 ? undefined : vectors[at],
        };
      }),
    });
  } catch (error) {
    console.error(`Tagging failed for ${input.articleId}:`, error);
  }
}
