"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import type { Id } from "@lyrid/backend/convex/_generated/dataModel";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { InlineError } from "@/components/in-place";
import {
  formatLibraryMeta,
  type LibraryFilter,
  matchesLibraryFilter,
} from "@/components/library-row";
import { LibraryRowActions } from "@/components/library-row-actions";
import { LibraryRowBody } from "@/components/library-row-body";
import { deskScroller } from "@/lib/desk-scroll";
import { useListKeys } from "@/lib/list-nav";
import { useOffline } from "@/lib/offline/context";
import { offlineUpNextRows } from "@/lib/offline/library";
import { invalidateTopicSearchCache } from "@/lib/topic-search-cache";

// The server ends a page at 8 articles, so asking for more gains nothing
const PAGE = 8;

/**
 * Unread articles, newest first, as plain rows. Archiving lives here because
 * the desk no longer lists them; rung 4 restyles the shelves.
 */
export function UpNextShelf({ filter = "all" }: { filter?: LibraryFilter }) {
  const reduced = useReducedMotion();
  const offline = useOffline();
  const isOffline = offline.status.isOfflineMode;
  const queryArgs = isOffline
    ? "skip"
    : filter === "all"
      ? {}
      : { kind: filter };
  const {
    results: liveResults,
    status: liveStatus,
    loadMore,
  } = usePaginatedQuery(api.home.upNextPage, queryArgs, {
    initialNumItems: PAGE,
  });
  const offlineResults = useMemo(
    () =>
      isOffline
        ? offlineUpNextRows(offline.articles, offline.outbox).filter((row) =>
            matchesLibraryFilter(row.kind, filter),
          )
        : [],
    [isOffline, offline.articles, offline.outbox, filter],
  );
  const results = isOffline ? offlineResults : liveResults;
  const status = isOffline ? "Exhausted" : liveStatus;
  const archiveArticle = useMutation(api.articles.archive);
  const restoreArticle = useMutation(api.articles.restore);
  const saveArticle = useMutation(api.savedArticles.save);
  const unsaveArticle = useMutation(api.savedArticles.unsave);
  // `u` undoes the latest archive, the same as the toast's Undo button
  type Archive = { articleId: Id<"articles">; expectedFinishedAt?: number };
  const lastArchived = useRef<Archive | null>(null);
  // A failed archive or save is shown on the shelf, where Retry can run it again
  const [failure, setFailure] = useState<{
    message: string;
    retry: () => Promise<void>;
  } | null>(null);
  const [retrying, setRetrying] = useState(false);
  // Loads the next page as the end of the list nears, so the reader just scrolls
  const end = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page re-observes the end, so a still-visible end loads the next page
  useEffect(() => {
    const target = end.current;
    if (status !== "CanLoadMore" || !target) return;
    if (typeof IntersectionObserver === "undefined") return;
    const watcher = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMore(PAGE);
      },
      { root: deskScroller(), rootMargin: "0px 0px 600px 0px" },
    );
    watcher.observe(target);
    return () => watcher.disconnect();
  }, [status, loadMore, results.length]);

  const undo = (change: Archive): Promise<void> => {
    if (lastArchived.current === change) lastArchived.current = null;
    const restored =
      isOffline || navigator.onLine === false
        ? offline.enqueueMutation({
            type: "article.restore",
            ...change,
          })
        : restoreArticle(change);
    return restored.then(
      () => {
        invalidateTopicSearchCache();
        setFailure(null);
      },
      () =>
        setFailure({
          message: "Couldn't restore it. Find it in search instead.",
          retry: () => undo(change),
        }),
    );
  };
  const archive = async (articleId: Id<"articles">, title: string) => {
    let change: Archive;
    try {
      const result =
        isOffline || navigator.onLine === false
          ? await offline
              .enqueueMutation({
                type: "article.archive",
                articleId,
                finishedAt: Date.now(),
              })
              .then(() => ({ changed: true, finishedAt: undefined }))
          : await archiveArticle({ articleId });
      invalidateTopicSearchCache();
      setFailure(null);
      if (!result?.changed) return;
      change = { articleId, expectedFinishedAt: result.finishedAt };
    } catch {
      setFailure({
        message: `Couldn't archive “${title}”.`,
        retry: () => archive(articleId, title),
      });
      return;
    }
    lastArchived.current = change;
    toast(`Archived “${title}”`, {
      action: { label: "Undo", onClick: () => void undo(change) },
    });
  };
  const toggleSaved = async (
    articleId: Id<"articles">,
    title: string,
    saved: boolean,
  ) => {
    try {
      await (saved ? unsaveArticle({ articleId }) : saveArticle({ articleId }));
      invalidateTopicSearchCache();
      setFailure(null);
    } catch {
      setFailure({
        message: `Couldn't update saved articles for “${title}”.`,
        retry: () => toggleSaved(articleId, title, saved),
      });
    }
  };

  useListKeys(
    {
      x: { action: "archive", leaves: true },
      s: { action: "save" },
      u: () => {
        if (!lastArchived.current) return false;
        void undo(lastArchived.current);
        return true;
      },
    },
    [
      ["x", "Archive"],
      ["u", "Undo the last archive"],
      ["s", "Save or unsave"],
    ],
  );

  if (
    results.length === 0 &&
    (status === "Exhausted" || status === "LoadingFirstPage")
  ) {
    if (status === "Exhausted" && filter !== "all") {
      return (
        <p className="py-10 text-center text-[13px] text-[var(--reader-muted)]">
          {filter === "books"
            ? "No books in Up next."
            : "No articles in Up next."}
        </p>
      );
    }
    return null;
  }
  return (
    // The shelf tab above already names it, so no heading of its own
    <section aria-label="Up next" className="mt-4">
      {failure && (
        <div className="mb-3">
          <InlineError
            message={failure.message}
            busy={retrying}
            onRetry={async () => {
              setRetrying(true);
              await failure.retry();
              setRetrying(false);
            }}
          />
        </div>
      )}
      <ul className="border-t border-[var(--reader-border)]">
        <AnimatePresence initial={false}>
          {results.map((article) => {
            const meta = formatLibraryMeta({
              kind: article.kind,
              author: article.author,
              source: article.source,
              minutes: article.minutes,
              bookProgress:
                "bookProgress" in article ? article.bookProgress : undefined,
              publishedAt: article.publishedAt,
              reading: article.reading,
            });
            return (
              <motion.li
                key={article._id}
                layout={reduced ? false : "position"}
                exit={
                  reduced
                    ? { opacity: 0 }
                    : { opacity: 0, x: 24, height: 0, overflow: "hidden" }
                }
                transition={{ duration: 0.24, ease: [0.2, 0.8, 0.2, 1] }}
                data-nav-row
                className="group/row list-row-surface relative -mx-2 !rounded-none border-b border-[var(--reader-border)] px-2 py-3.5"
              >
                <LibraryRowBody
                  href={`/read/${article._id}`}
                  title={article.title}
                  excerpt={article.excerpt}
                  imageUrl={article.imageUrl}
                  kind={article.kind}
                  meta={meta}
                  actions={
                    <UpNextActions
                      articleId={article._id}
                      title={article.title}
                      onToggle={(saved) =>
                        void toggleSaved(article._id, article.title, saved)
                      }
                      onArchive={() => void archive(article._id, article.title)}
                    />
                  }
                />
              </motion.li>
            );
          })}
        </AnimatePresence>
      </ul>
      {status !== "Exhausted" && (
        <div ref={end} className="py-3">
          <button
            type="button"
            data-nav-item
            onClick={() => loadMore(PAGE)}
            disabled={status !== "CanLoadMore"}
            className="py-2 text-[13px] text-[var(--reader-muted)] underline decoration-[var(--reader-border-strong)] underline-offset-[3px] hover:text-[var(--reader-fg)] disabled:no-underline"
          >
            {status === "LoadingMore" ? "Loading more" : "More"}
          </button>
        </div>
      )}
    </section>
  );
}

function UpNextActions({
  articleId,
  title,
  onToggle,
  onArchive,
}: {
  articleId: Id<"articles">;
  title: string;
  onToggle: (saved: boolean) => void;
  onArchive: () => void;
}) {
  const saved = useQuery(api.savedArticles.isSaved, { articleId });
  return (
    <LibraryRowActions
      title={title}
      saved={saved}
      onToggleSave={onToggle}
      onArchive={onArchive}
    />
  );
}
