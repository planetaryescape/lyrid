"use client";
import {
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  pushReturn,
  type ReturnEntry,
  returnedTo,
} from "@/lib/paragraph-return";
import {
  flashParagraph,
  getArticleBody,
  getParagraphs,
} from "@/lib/paragraphs";

/** Longest a jump's own scroll is treated as the reader's Plain scrolling. */
const SETTLE_MS = 1500;

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const anchors = new WeakMap<ReturnEntry, HTMLElement>();

function capturePlace(paragraphs: HTMLElement[]): ReturnEntry {
  const top =
    document.querySelector(".reader-toolbar")?.getBoundingClientRect().bottom ??
    0;
  const paragraph = paragraphs.findIndex(
    (el) => el.getBoundingClientRect().bottom > top,
  );
  const result = { scrollY: window.scrollY, paragraph: Math.max(0, paragraph) };
  const anchor = paragraphs[paragraph]?.getBoundingClientRect();
  if (!anchor || anchor.top >= window.innerHeight || window.scrollY === 0)
    return result;
  const place = { ...result, offset: anchor.top };
  anchors.set(place, paragraphs[paragraph]);
  return place;
}

function scrollPosition(article: HTMLElement | null, place?: ReturnEntry) {
  if (place?.offset === undefined) return place?.scrollY;
  let anchor = anchors.get(place);
  if (!anchor?.isConnected) {
    anchor = getParagraphs(getArticleBody(article))[place.paragraph];
    if (!anchor) return place.scrollY;
    anchors.set(place, anchor);
  }
  return Math.max(
    0,
    window.scrollY + anchor.getBoundingClientRect().top - place.offset,
  );
}

/**
 * Every in-article jump goes through `jump`, which remembers where the reader was.
 * `back` returns to the newest remembered place with the same scroll the jump used.
 * Scrolling back to within a viewport of that place yourself also counts as returning.
 */
export function useParagraphReturn(
  articleRef: RefObject<HTMLElement | null>,
  scope?: string,
) {
  const [stack, setStackState] = useState<ReturnEntry[]>([]);
  // A ref mirrors the stack so scroll and key handlers never act on a stale copy.
  const stackRef = useRef<ReturnEntry[]>([]);
  const lastScope = useRef(scope);
  const settling = useRef<number | null>(null);
  const cancelSettle = useRef<(() => void) | null>(null);

  const setStack = useCallback((next: ReturnEntry[]) => {
    stackRef.current = next;
    setStackState(next);
  }, []);

  useEffect(() => {
    if (scope === lastScope.current) return;
    lastScope.current = scope;
    cancelSettle.current?.();
    setStack([]);
  }, [scope, setStack]);

  // A jump's own scroll is not the reader scrolling back, so scroll events are ignored
  // until it lands (scrollend, or the timeout where scrollend is unsupported).
  const settle = useCallback(() => {
    cancelSettle.current?.();
    const done = () => {
      window.removeEventListener("scrollend", done);
      if (cancelSettle.current !== done) return;
      if (settling.current !== null) window.clearTimeout(settling.current);
      settling.current = null;
      cancelSettle.current = null;
    };
    window.addEventListener("scrollend", done, { once: true });
    settling.current = window.setTimeout(done, SETTLE_MS);
    cancelSettle.current = done;
  }, []);

  const jump = useCallback(
    (index: number) => {
      const body = getArticleBody(articleRef.current);
      const paragraphs = getParagraphs(body);
      const el = paragraphs[index];
      if (!el) return false;
      setStack(
        pushReturn(
          stackRef.current,
          capturePlace(paragraphs),
          window.innerHeight,
          scrollPosition(articleRef.current, stackRef.current.at(-1)),
        ),
      );
      settle();
      // flashParagraph always scrolls smoothly; reduced motion lands first, instantly.
      if (reducedMotion())
        el.scrollIntoView({ block: "center", behavior: "instant" });
      flashParagraph(el);
      return true;
    },
    [articleRef, setStack, settle],
  );

  const back = useCallback(() => {
    const current = stackRef.current;
    const last = current[current.length - 1];
    if (!last) return;
    setStack(current.slice(0, -1));
    settle();
    window.scrollTo({
      top: scrollPosition(articleRef.current, last),
      behavior: reducedMotion() ? "instant" : "smooth",
    });
  }, [articleRef, setStack, settle]);

  useEffect(() => {
    const onScroll = () => {
      if (settling.current !== null || !stackRef.current.length) return;
      const next = returnedTo(
        stackRef.current,
        window.scrollY,
        window.innerHeight,
        scrollPosition(articleRef.current, stackRef.current.at(-1)),
      );
      if (next !== stackRef.current) setStack(next);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      cancelSettle.current?.();
    };
  }, [articleRef, setStack]);

  return { top: stack[stack.length - 1] ?? null, jump, back };
}
