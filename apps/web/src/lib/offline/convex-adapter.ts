import { api } from "@marginalia/backend/convex/_generated/api";
import type { Id } from "@marginalia/backend/convex/_generated/dataModel";
import type { ReadingCheckpoint } from "@marginalia/backend/reading-activity";
import type { ConvexReactClient } from "convex/react";
import { drainCheckpoints } from "@/lib/checkpoint-queue";
import { CONVEX_SITE_URL } from "@/lib/convex-site";
import { getConvexToken } from "@/lib/convex-token";
import type { MarkColor } from "@/lib/mark-colours";
import { browserImageCache, type OfflineImage } from "./images";
import type {
  ArticleBundleResponse,
  BookUnitBundleResponse,
  ManifestPage,
  OfflineSyncAdapter,
} from "./sync";
import { warmShellRoutes } from "./warm-shell";

const CHECKPOINT_TIMEOUT_MS = 5_000;

async function askForImage(
  { articleId, url }: OfflineImage,
  signal: AbortSignal,
) {
  const token = await getConvexToken(undefined, undefined, signal);
  if (!token) return new Response(null, { status: 401 });
  return fetch(`${CONVEX_SITE_URL}/api/offline/image`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ articleId, url }),
    signal,
  });
}

export function createConvexOfflineAdapter(
  convex: ConvexReactClient,
  readerId: string,
  preloadShell?: () => Promise<unknown>,
): OfflineSyncAdapter {
  const sendCheckpoint = async (snapshot: ReadingCheckpoint) => {
    await convex.mutation(api.readingActivity.checkpoint, snapshot);
  };
  return {
    async fetchManifestPage(cursor, numItems) {
      const result = await convex.query(api.offlineSync.manifest, {
        paginationOpts: { cursor, numItems },
      });
      return result as unknown as ManifestPage;
    },

    async fetchArticleBundle(articleId) {
      const result = await convex.query(api.offlineSync.articleBundle, {
        articleId: articleId as Id<"articles">,
        paged: true,
      });
      return result as unknown as ArticleBundleResponse | null;
    },

    async fetchBookUnitBundle(articleId, unitIndex) {
      const result = await convex.query(api.offlineSync.bookUnitBundle, {
        articleId: articleId as Id<"articles">,
        unitIndex,
        paged: true,
      });
      return result as unknown as BookUnitBundleResponse | null;
    },

    async fetchMarginaliaPage(args) {
      const result = await convex.query(api.offlineSync.marginaliaPage, {
        articleId: args.articleId as Id<"articles">,
        unitIndex: args.unitIndex,
        kind: args.kind,
        paginationOpts: { cursor: args.cursor, numItems: args.numItems },
      });
      return result as never;
    },

    async fetchBookImagePage(articleId, cursor, numItems) {
      return convex.query(api.offlineSync.bookImagePage, {
        articleId: articleId as Id<"articles">,
        paginationOpts: { cursor, numItems },
      });
    },

    async createHighlight(args) {
      const id = await convex.mutation(api.highlights.create, {
        articleId: args.articleId as Id<"articles">,
        kind: args.kind,
        color: args.color as MarkColor,
        text: args.text,
        occurrence: args.occurrence,
        paragraphIndex: args.paragraphIndex,
        unitIndex: args.unitIndex,
        clientKey: args.clientKey,
      });
      return String(id);
    },

    async setHighlightColor(args) {
      await convex.mutation(api.highlights.setColor, {
        highlightId: args.highlightId as Id<"highlights">,
        color: args.color as MarkColor,
      });
    },

    async removeHighlight(args) {
      await convex.mutation(api.highlights.remove, {
        highlightId: args.highlightId as Id<"highlights">,
      });
    },

    async createNote(args) {
      const id = await convex.mutation(api.userNotes.create, {
        articleId: args.articleId as Id<"articles">,
        selectedText: args.selectedText,
        selectedStartOffset: args.selectedStartOffset,
        selectedEndOffset: args.selectedEndOffset,
        unitIndex: args.unitIndex,
        annotationId: args.annotationId as Id<"annotations"> | undefined,
        prompt: args.prompt,
        content: args.content,
        contentPlain: args.contentPlain,
        clientKey: args.clientKey,
      });
      return String(id);
    },

    async updateNote(args) {
      await convex.mutation(api.userNotes.update, {
        noteId: args.noteId as Id<"userNotes">,
        content: args.content,
        contentPlain: args.contentPlain,
      });
    },

    async removeNote(args) {
      await convex.mutation(api.userNotes.remove, {
        noteId: args.noteId as Id<"userNotes">,
      });
    },

    async keepMarginNote({ annotationId, paragraphIndex, copy }) {
      const id = await convex.mutation(api.companionThreads.keepAnnotation, {
        annotationId: annotationId as Id<"annotations">,
        paragraphIndex,
        copy: { ...copy, articleId: copy.articleId as Id<"articles"> },
      });
      return String(id);
    },

    async keepAnswer(args) {
      return convex.mutation(api.companionThreads.keep, {
        ...args,
        articleId: args.articleId as Id<"articles">,
      });
    },

    async updateAnswer(args) {
      await convex.mutation(api.companionThreads.updateTurns, {
        ...args,
        threadId: args.threadId as Id<"companionThreads">,
      });
    },

    async recordLookup(args) {
      await convex.mutation(api.lookups.record, {
        ...args,
        articleId: args.articleId as Id<"articles">,
      });
    },

    async removeAnswer(args) {
      await convex.mutation(api.companionThreads.remove, {
        threadId: args.threadId as Id<"companionThreads">,
      });
    },

    async archiveArticle(args) {
      await convex.mutation(api.articles.archive, {
        articleId: args.articleId as Id<"articles">,
      });
    },

    async restoreArticle(args) {
      await convex.mutation(api.articles.restore, {
        articleId: args.articleId as Id<"articles">,
        expectedFinishedAt: args.expectedFinishedAt,
      });
    },

    sendCheckpoint,

    async recordBookProgress(args) {
      await convex.mutation(api.books.recordProgress, {
        articleId: args.articleId as Id<"articles">,
        unitIndex: args.unitIndex,
        unitKey: args.unitKey,
        scrollPercent: args.scrollPercent,
        paragraphIndex: args.paragraphIndex,
      });
    },

    async drainCheckpoints() {
      await drainCheckpoints(
        (snapshot) =>
          Promise.race([
            sendCheckpoint(snapshot),
            new Promise<never>((_resolve, reject) => {
              setTimeout(
                () => reject(new Error("Reading activity hasn't synced yet.")),
                CHECKPOINT_TIMEOUT_MS,
              );
            }),
          ]),
        readerId,
      );
    },

    imageCache: () => browserImageCache(askForImage),
    warmShellRoutes: () => warmShellRoutes(preloadShell),
  };
}
