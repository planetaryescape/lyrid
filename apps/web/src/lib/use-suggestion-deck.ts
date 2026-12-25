"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DeskPlace } from "@/lib/desk-memory";
import { useOffline } from "@/lib/offline/context";
import {
  offlineShortestUnread,
  offlineSuggestionsForWindow,
} from "@/lib/offline/library";
import {
  annotateAheadIds,
  appendFitting,
  type DeckView,
  deckView,
  shouldLoadMore,
} from "@/lib/suggestion-deck";

// Cards fetched per page once the first three are used up
export const PAGE_SIZE = 10;
export type Card = FunctionReturnType<typeof api.suggestions.forWindow>[number];

export type SuggestionDeck = {
  /** "loading" until the first answer arrives and whenever the next page is on its way. */
  view: DeckView;
  card: Card | undefined;
  index: number;
  size: number;
  exhausted: boolean;
  /** Only asked for once nothing in the window fits. */
  shortest:
    | FunctionReturnType<typeof api.suggestions.shortestUnread>
    | undefined;
  /** Moves past the card at `fromIndex`; a stale index can't skip a second card. */
  advance: (fromIndex: number) => void;
  /** Steps back to the card before `fromIndex`; the deck keeps what was shown. */
  back: (fromIndex: number) => void;
  /** What a later visit needs to carry on from this card. */
  place: Pick<DeskPlace, "head" | "deck" | "index">;
};

/**
 * The cards for one time window: the server's best few first, then the rest one
 * page at a time. The deck only grows, so a live update can't move a card the
 * reader has already been shown. The caller keys it by window, so nothing from
 * a previous browse leaks into the next.
 */
export function useSuggestionDeck(
  requestedMinutes: number,
  resume?: DeskPlace,
): SuggestionDeck {
  const { status: offlineStatus, articles, outbox } = useOffline();
  const isOffline = offlineStatus.isOfflineMode;
  const [captured, setCaptured] = useState(Boolean(resume?.head));
  const live = useQuery(
    api.suggestions.forWindow,
    isOffline || captured ? "skip" : { requestedMinutes },
  );
  // Keep the first answer: a live update mustn't reshuffle cards mid-browse.
  // Seeded from the query's current value so a prefetched answer renders at once.
  const [head, setHead] = useState(resume?.head ?? live);
  useEffect(() => {
    if (live && !head) setHead(live);
    if (live !== undefined) setCaptured(true);
  }, [live, head]);

  const [index, setIndex] = useState(resume?.index ?? 0);
  const [offlineIndex, setOfflineIndex] = useState(resume?.index ?? 0);
  // Keep the warm head fast path; continuation starts only as its end nears.
  const continueDeck =
    !isOffline &&
    head !== undefined &&
    (index > 0 ||
      head.filter((card) => card.estimatedReadMinutes <= requestedMinutes)
        .length < 2);
  const { results, status, loadMore } = usePaginatedQuery(
    api.suggestions.moreForWindow,
    continueDeck ? { requestedMinutes } : "skip",
    { initialNumItems: PAGE_SIZE },
  );
  const [deck, setDeck] = useState<Card[]>(
    () => resume?.deck ?? appendFitting([], live ?? [], requestedMinutes),
  );
  const canLoadMore = status === "CanLoadMore";
  const exhausted = status === "Exhausted";
  useEffect(() => {
    if (isOffline || !head) return;
    const next = appendFitting(deck, [...head, ...results], requestedMinutes);
    if (next.length !== deck.length) setDeck(next);
    // Judged on the deck after this merge, so one page doesn't trigger a second fetch
    if (shouldLoadMore({ length: next.length, index, canLoadMore })) {
      loadMore(PAGE_SIZE);
    }
  }, [
    isOffline,
    head,
    results,
    deck,
    index,
    canLoadMore,
    loadMore,
    requestedMinutes,
  ]);

  // Long articles are annotated only when they are about to be offered: the
  // card shown and the next two. Each id is asked for once per deck; one that
  // fails (a backend without the mutation, or the rate limit) is retried on
  // the next card.
  const annotateAhead = useMutation(api.articles.annotateAhead);
  const requested = useRef(new Set<string>());
  useEffect(() => {
    if (isOffline) return;
    const ids = annotateAheadIds(deck, index, requested.current);
    if (!ids.length) return;
    for (const id of ids) requested.current.add(id);
    annotateAhead({ articleIds: ids }).catch(() => {
      for (const id of ids) requested.current.delete(id);
    });
  }, [isOffline, deck, index, annotateAhead]);

  const offlineDeck = useMemo(
    () =>
      isOffline
        ? offlineSuggestionsForWindow(articles, outbox, requestedMinutes)
        : [],
    [isOffline, articles, outbox, requestedMinutes],
  );
  const offlineShortest = useMemo(
    () => (isOffline ? offlineShortestUnread(articles, outbox) : undefined),
    [isOffline, articles, outbox],
  );

  const effectiveDeck = isOffline ? offlineDeck : deck;
  const effectiveExhausted = isOffline ? true : exhausted;
  const shownIndex = isOffline ? offlineIndex : index;
  const setShownIndex = isOffline ? setOfflineIndex : setIndex;
  const view = isOffline
    ? deckView({
        length: effectiveDeck.length,
        index: shownIndex,
        exhausted: true,
      })
    : head === undefined
      ? "loading"
      : deckView({ length: deck.length, index, exhausted });
  const shortest = useQuery(
    api.suggestions.shortestUnread,
    !isOffline && view === "empty" ? {} : "skip",
  );

  return {
    view,
    card: effectiveDeck[shownIndex],
    index: shownIndex,
    size: effectiveDeck.length,
    exhausted: effectiveExhausted,
    place: { head, deck, index: shownIndex },
    shortest: isOffline ? offlineShortest : shortest,
    advance: (fromIndex) =>
      setShownIndex((current) =>
        current === fromIndex ? current + 1 : current,
      ),
    back: (fromIndex) =>
      setShownIndex((current) =>
        current === fromIndex ? Math.max(0, current - 1) : current,
      ),
  };
}
