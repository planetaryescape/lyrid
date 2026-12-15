"use node";

import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { action } from "./functions";
import { generateObjectWithFallback } from "./lib/aiModels";
import {
  NARRATION_VERSION,
  narrationPrompt,
  narrationSchema,
  narrationSource,
  readSource,
  validateNarration,
  validateNarrationInput,
} from "./lib/narration";
import { loadReaderAI } from "./lib/router";
import { narrationKey } from "./lib/sharedCache";
import { providerObjectSchema } from "./lib/structuredOutput";
import { requireReaderLimit } from "./limits";

const RETRY = "This passage couldn't be prepared for listening. Retry.";
const ARTICLE = "This article isn't available for listening. Retry.";
const REFUSED_KEY =
  "Your AI provider didn't accept your saved key. Update it in Your account, then Retry.";

export const prepare = action({
  args: {
    articleId: v.id("articles"),
    text: v.string(),
    kind: v.union(
      v.literal("prose"),
      v.literal("heading"),
      v.literal("list"),
      v.literal("table"),
      v.literal("code"),
      v.literal("image"),
    ),
    lang: v.optional(v.string()),
  },
  returns: v.object({ text: v.string(), version: v.string() }),
  handler: async (ctx, args): Promise<{ text: string; version: string }> => {
    const assertArticle = async () => {
      try {
        await ctx.runQuery(internal.speech.assertArticle, {
          articleId: args.articleId,
          userId: ctx.readerId,
        });
      } catch {
        throw new ConvexError(ARTICLE);
      }
    };
    // Authorization and input checks precede budgets, routing and key access.
    await assertArticle();
    let source: string;
    try {
      validateNarrationInput(args.text, args.lang);
      source = narrationSource(args.text, args.kind);
    } catch {
      throw new ConvexError(RETRY);
    }
    await requireReaderLimit(ctx, ctx.readerId, "speechPreparation");
    const cacheKey = await narrationKey(source, args.kind, args.lang);
    const cached = await ctx.runQuery(
      internal.sharedCommentary.getSharedNarration,
      { key: cacheKey, version: NARRATION_VERSION },
    );
    if (cached !== null) {
      await assertArticle();
      return { text: cached, version: NARRATION_VERSION };
    }
    let text: string;
    try {
      const ai = await loadReaderAI(ctx, ctx.readerId, { roles: ["quick"] });
      const chain = ai.chain("quick", { plan: false });
      if (!chain.length || chain[0].provider === "chatgpt") {
        await assertArticle();
        return {
          text: readSource(source, args.kind, args.lang),
          version: "source-1",
        };
      }
      const targets = chain.filter((target) => target.provider !== "chatgpt");
      const result = await generateObjectWithFallback({
        schema: narrationSchema,
        providerSchemaForTarget: (modelId) =>
          providerObjectSchema(modelId, narrationSchema),
        ...narrationPrompt(source, args.kind, args.lang),
        targets: targets.slice(0, 2),
        maxParseAttempts: 1,
        maxOutputTokens: 1400,
        deadlineMs: 20_000,
        denyDataCollection: true,
      });
      text = validateNarration(source, result.object, args.kind);
    } catch (error) {
      if (
        error instanceof ConvexError &&
        typeof error.data === "string" &&
        /^(?:OpenRouter|OpenAI|Anthropic) didn't accept your saved key\. Update it in Your account\.$/.test(
          error.data,
        )
      )
        throw new ConvexError(REFUSED_KEY);
      throw new ConvexError(RETRY);
    }
    await assertArticle();
    await ctx.runMutation(internal.sharedCommentary.putSharedNarration, {
      key: cacheKey,
      version: NARRATION_VERSION,
      text,
    });
    return { text, version: NARRATION_VERSION };
  },
});
