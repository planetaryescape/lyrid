"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { useQuery } from "convex/react";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowUp } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { AiFailure } from "@/components/connect-service";
import { QueryBoundary } from "@/components/desk/query-boundary";
import { InlineError } from "@/components/in-place";
import { Keycap } from "@/components/keycap";
import { LibraryMatches } from "@/components/library-matches";
import {
  type LibraryFilter,
  LibraryTypeFilter,
  libraryFilterFromUrl,
} from "@/components/library-row";
import {
  FinishedShelf,
  LovedShelf,
  SavedShelf,
  type ShelfId,
} from "@/components/library-shelves";
import { LibraryThread, type LibraryTurn } from "@/components/library-thread";
import { LibraryTopic } from "@/components/library-topic";
import { ScriptureKeepsShelf } from "@/components/scripture-keeps-shelf";
import { UpNextShelf } from "@/components/up-next-shelf";
import { answerBuffer } from "@/lib/answer-buffer";
import { ReaderRequestError, streamFromConvex } from "@/lib/companion";
import { useTabKeys } from "@/lib/list-nav";
import { useOffline } from "@/lib/offline/context";
import { offlineUnreadRecords } from "@/lib/offline/library";
import { useShortcuts } from "@/lib/shortcuts";

const EASE = [0.22, 1, 0.36, 1] as const;

/** Two plain phrases, not buttons: they ask the question for you when clicked. */
const EXAMPLES = ["what did I love recently?", "a short read for tonight"];

type Turn = LibraryTurn;

function Librarian() {
  const reduced = useReducedMotion();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const followRef = useRef(true);
  useShortcuts({ "/": () => inputRef.current?.focus() }, true, {
    help: { group: "Library", keys: [["/", "Ask your library"]] },
  });

  const ask = useCallback(
    async (question: string) => {
      const q = question.trim();
      if (!q || streaming) return;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const current = () =>
        abortRef.current === controller && !controller.signal.aborted;
      const history = turns;
      setTurns([
        ...history,
        { role: "user", content: q },
        { role: "assistant", content: "" },
      ]);
      setDraft("");
      setError(null);
      setStreaming(true);
      let answer = "";
      const buffer = answerBuffer(() => {
        if (!current()) return;
        setTurns((t) => [
          ...t.slice(0, -1),
          { role: "assistant", content: answer },
        ]);
      });
      try {
        await streamFromConvex(
          "/api/library",
          { question: q, history },
          {
            signal: controller.signal,
            onModel: () => {},
            onText: (chunk) => {
              if (!current()) return;
              answer += chunk;
              buffer.schedule();
            },
          },
        );
        if (current() && !answer.trim())
          setError("No answer came back. Try asking again.");
      } catch (e) {
        if (current())
          setError(
            e instanceof ReaderRequestError && e.code
              ? e.message
              : "Couldn't reach the librarian. Try again.",
          );
      } finally {
        buffer.flush();
        if (current()) setStreaming(false);
      }
    },
    [streaming, turns],
  );

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    const scroller = endRef.current?.closest(".desk-route");
    if (!scroller) return;
    const update = () => {
      followRef.current =
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <
        120;
    };
    scroller.addEventListener("scroll", update, { passive: true });
    return () => scroller.removeEventListener("scroll", update);
  }, []);

  const length = turns.reduce((n, t) => n + t.content.length, 0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: follow the answer as it streams in
  useEffect(() => {
    if (turns.length > 2 && followRef.current)
      endRef.current?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }, [length, turns.length]);

  return (
    <div className="min-w-0">
      <motion.h1
        initial={reduced ? false : { opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.55, ease: EASE }}
        className="font-serif font-light tracking-tight leading-[1.05] text-[clamp(2.25rem,5vw,3.75rem)]"
      >
        What are you looking for?
      </motion.h1>
      <p className="mt-3 max-w-xl text-[15px] leading-relaxed text-[var(--reader-fg-soft)]">
        Find something you half-remember, recall what you thought of it, or pick
        your next read from what you haven&apos;t opened yet.
      </p>

      {turns.length > 0 && (
        <>
          {/* Keyed by the question count so a new question folds the earlier ones */}
          <LibraryThread
            key={turns.length}
            turns={turns}
            streaming={streaming}
          />
          {error && (
            <div className="mt-6">
              <AiFailure>
                <p className="text-[13px] text-[var(--danger)]">{error}</p>
              </AiFailure>
            </div>
          )}
        </>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask(draft);
        }}
        className="focus-frame mt-8 flex items-center gap-2 h-12 max-w-2xl rounded-full pl-5 pr-1.5 bg-[var(--reader-chip)] ring-1 ring-[var(--reader-border)] focus-within:ring-[var(--reader-focus)] transition-shadow"
      >
        <input
          ref={inputRef}
          value={draft}
          aria-keyshortcuts="/"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Escape") e.currentTarget.blur();
          }}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={
            turns.length
              ? "Ask a follow-up"
              : "That piece about cows last month… or something about science"
          }
          aria-label="Ask your library"
          className="flex-1 min-w-0 bg-transparent text-[15px] outline-none placeholder:text-[var(--reader-muted)]"
        />
        <Keycap>/</Keycap>
        <button
          type="submit"
          disabled={!draft.trim() || streaming}
          aria-label="Ask"
          className="w-11 h-11 md:w-9 md:h-9 shrink-0 flex items-center justify-center rounded-full bg-[var(--ink)] text-[var(--reader-bg)] disabled:opacity-30 transition-opacity"
        >
          <ArrowUp size={16} strokeWidth={2.5} />
        </button>
      </form>

      {turns.length > 0 && (
        <p className="mt-3 text-[13px]">
          <button
            type="button"
            onClick={() => {
              abortRef.current?.abort();
              abortRef.current = null;
              setTurns([]);
              setError(null);
              setStreaming(false);
              inputRef.current?.focus();
            }}
            className="py-2 text-[var(--reader-muted)] underline decoration-[var(--reader-border-strong)] underline-offset-[3px] hover:text-[var(--reader-fg)]"
          >
            New question
          </button>
        </p>
      )}

      {turns.length === 0 && (
        <p className="mt-3 text-[13px] text-[var(--reader-muted)]">
          Try{" "}
          <button
            type="button"
            onClick={() => ask(EXAMPLES[0])}
            className="py-2 text-[var(--reader-fg-soft)] underline decoration-[var(--reader-border-strong)] underline-offset-[3px] hover:text-[var(--reader-fg)]"
          >
            “{EXAMPLES[0]}”
          </button>{" "}
          or{" "}
          <button
            type="button"
            onClick={() => ask(EXAMPLES[1])}
            className="py-2 text-[var(--reader-fg-soft)] underline decoration-[var(--reader-border-strong)] underline-offset-[3px] hover:text-[var(--reader-fg)]"
          >
            “{EXAMPLES[1]}”
          </button>
        </p>
      )}
      <div ref={endRef} />
    </div>
  );
}

const SHELVES: ShelfId[] = ["saved", "loved", "finished"];

/** The shelf named in `?shelf=`; anything else is Up next. */
function shelfFromUrl(value: string | null): ShelfId | "up-next" {
  return SHELVES.find((shelf) => shelf === value) ?? "up-next";
}

function libraryHref(shelf: ShelfId | "up-next", filter: LibraryFilter) {
  const query = new URLSearchParams();
  if (shelf !== "up-next") query.set("shelf", shelf);
  if (filter !== "all") query.set("type", filter);
  const qs = query.toString();
  return qs ? `/library?${qs}` : "/library";
}

function Shelves() {
  const params = useSearchParams();
  const offline = useOffline();
  const isOffline = offline.status.isOfflineMode;
  const shelf = shelfFromUrl(params.get("shelf"));
  const typeFilter = libraryFilterFromUrl(params.get("type"));
  const matchesFor = params.get("q")?.trim() ?? "";
  const topic = params.get("topic")?.trim() ?? "";
  const shelfArgs = matchesFor || topic || isOffline ? "skip" : {};
  const overview = useQuery(api.home.counts, shelfArgs);
  const counts = useQuery(api.articleMetadata.counts, shelfArgs);
  const finished = useQuery(api.impressions.recentCount, shelfArgs);
  const keptCount = useQuery(api.scriptureKeeps.count, shelfArgs);
  const offlineUnread = isOffline
    ? offlineUnreadRecords(offline.articles, offline.outbox)
    : null;
  const offlineUnreadCount = offlineUnread ? offlineUnread.length : null;
  const bookCount = isOffline
    ? (offlineUnread?.filter((record) => record.isBook).length ?? null)
    : shelf === "up-next"
      ? (overview?.books ?? null)
      : null;
  const tabs: {
    id: ShelfId | "up-next";
    label: string;
    href: string;
    count: number | null;
  }[] = [
    {
      id: "up-next",
      label: "Up next",
      href: libraryHref("up-next", typeFilter),
      count: isOffline ? offlineUnreadCount : (overview?.waiting ?? null),
    },
    {
      id: "saved",
      label: "Saved",
      href: libraryHref("saved", typeFilter),
      count:
        counts?.saved != null && keptCount !== undefined
          ? counts.saved + keptCount
          : null,
    },
    {
      id: "loved",
      label: "Loved",
      href: libraryHref("loved", typeFilter),
      count: counts?.loved ?? null,
    },
    {
      id: "finished",
      label: "Finished",
      href: libraryHref("finished", typeFilter),
      count: finished ?? null,
    },
  ];

  useTabKeys(tabs, shelf);

  // A topic from the desk's search lists its matches; the shelves return with Back
  if (matchesFor) return <LibraryMatches query={matchesFor} />;
  if (topic) return <LibraryTopic topic={topic} />;

  return (
    <>
      <nav
        aria-label="Shelves"
        data-nav-tabs
        className="mt-10 flex flex-wrap gap-x-6 gap-y-1 border-b border-[var(--reader-border)] pb-2.5 text-[14.5px] text-[var(--reader-muted)]"
      >
        {tabs.map((tab) => {
          const current = tab.id === shelf;
          return (
            <Link
              key={tab.id}
              href={tab.href}
              scroll={false}
              aria-current={current ? "page" : undefined}
              className="py-1 hover:text-[var(--reader-fg)] aria-[current=page]:font-medium aria-[current=page]:text-[var(--reader-fg)]"
            >
              {tab.label}
              {tab.count !== null && (
                <small className="ml-1.5 text-[12px] font-normal tabular-nums text-[var(--reader-muted)]">
                  {tab.count}
                </small>
              )}
            </Link>
          );
        })}
      </nav>
      <LibraryTypeFilter
        filter={typeFilter}
        hrefFor={(next) => libraryHref(shelf, next)}
        bookCount={bookCount}
      />
      {shelf === "up-next" && <UpNextShelf filter={typeFilter} />}
      {shelf === "saved" && (
        <>
          <SavedShelf filter={typeFilter} />
          {typeFilter !== "books" && (
            <QueryBoundary
              fallback={(retry) => (
                <InlineError
                  message="Kept Bible passages could not load."
                  onRetry={retry}
                />
              )}
            >
              <ScriptureKeepsShelf />
            </QueryBoundary>
          )}
        </>
      )}
      {shelf === "loved" && <LovedShelf filter={typeFilter} />}
      {shelf === "finished" && <FinishedShelf filter={typeFilter} />}
    </>
  );
}

export default function LibraryPage() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto w-full max-w-[1180px] px-5 md:px-10 pt-[clamp(0.75rem,4svh,3rem)] pb-10"
    >
      {/* useSearchParams needs a Suspense boundary for static rendering */}
      <Suspense fallback={null}>
        <div className="min-w-0 max-w-[680px]">
          <Librarian />
          <Shelves />
        </div>
      </Suspense>
    </main>
  );
}
