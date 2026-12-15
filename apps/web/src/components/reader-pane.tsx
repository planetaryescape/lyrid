"use client";

import { X } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { getArticleBody, getParagraphs } from "@/lib/paragraphs";

/** One docked reading surface for notes, whole-article answers, and future study. */
export function ReaderPane({
  title,
  onClose,
  children,
  focusFallback,
  leavingForSource,
  style,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  focusFallback?: RefObject<HTMLElement | null>;
  leavingForSource?: RefObject<boolean>;
  style?: React.CSSProperties & { [key: `--${string}`]: string | number };
}) {
  const paneRef = useRef<HTMLDialogElement>(null);
  const [mounted, setMounted] = useState(false);
  useLayoutEffect(() => setMounted(true), []);
  useLayoutEffect(() => {
    if (!mounted) return;
    const root = document.documentElement;
    delete root.dataset.readerPaneClosing;
    const opener = document.activeElement;
    const captureAnchor = () => {
      const body = getArticleBody(focusFallback?.current ?? null);
      const blocks = body
        ? Array.from(
            new Set([
              ...getParagraphs(body),
              ...body.querySelectorAll<HTMLElement>(".q1,.q2,.q3,.q4,.p,.m"),
            ]),
          ).sort((a, b) =>
            a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
              ? -1
              : 1,
          )
        : [];
      const paragraph = blocks.find((candidate) => {
        const rect = candidate.getBoundingClientRect();
        return rect.bottom > 0 && rect.top < window.innerHeight;
      });
      return paragraph
        ? { paragraph, top: paragraph.getBoundingClientRect().top }
        : null;
    };
    const restoreAnchor = (anchor: ReturnType<typeof captureAnchor>) => {
      if (!anchor?.paragraph.isConnected) return;
      window.scrollBy({
        top: anchor.paragraph.getBoundingClientRect().top - anchor.top,
        behavior: "instant",
      });
    };
    const beforeOpen = captureAnchor();
    root.dataset.readerPane = "";
    const pane = paneRef.current;
    const syncModal = () => {
      if (!pane?.isConnected) return;
      const modal = window.matchMedia("(max-width: 1023px)").matches;
      if (modal && !pane.open) pane.showModal();
      else if (!modal && !pane.open) pane.show();
      else if (modal && !pane.matches(":modal")) {
        pane.close();
        pane.showModal();
      } else if (!modal && pane.matches(":modal")) {
        pane.close();
        pane.show();
      }
      if (modal) pane.focus({ preventScroll: true });
    };
    syncModal();
    const media = window.matchMedia("(max-width: 1023px)");
    media.addEventListener("change", syncModal);
    const openFrame = window.requestAnimationFrame(() =>
      restoreAnchor(beforeOpen),
    );
    return () => {
      media.removeEventListener("change", syncModal);
      window.cancelAnimationFrame(openFrame);
      const beforeClose = leavingForSource?.current ? null : captureAnchor();
      delete root.dataset.readerPane;
      root.dataset.readerPaneClosing = "";
      window.setTimeout(() => {
        if (!root.hasAttribute("data-reader-pane"))
          delete root.dataset.readerPaneClosing;
      }, 240);
      if (beforeClose)
        window.requestAnimationFrame(() => restoreAnchor(beforeClose));
      const active = document.activeElement;
      const shouldRestoreFocus =
        active === document.body || Boolean(pane?.contains(active));
      const returnTarget =
        opener instanceof HTMLElement &&
        opener !== document.body &&
        opener.isConnected
          ? opener
          : focusFallback?.current;
      if (pane?.open) pane.close();
      if (shouldRestoreFocus) returnTarget?.focus({ preventScroll: true });
    };
  }, [focusFallback, leavingForSource, mounted]);

  const onKeyDownCapture = (event: KeyboardEvent<HTMLElement>) => {
    if (
      event.key !== "Escape" ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };

  return !mounted
    ? null
    : createPortal(
        <dialog
          ref={paneRef}
          aria-label={title}
          tabIndex={-1}
          onKeyDownCapture={onKeyDownCapture}
          onCancel={(event) => {
            event.preventDefault();
            onClose();
          }}
          className="reader-pane fixed inset-x-0 bottom-0 z-50 m-0 h-[var(--app-viewport-height)] max-h-none w-full max-w-none flex-col border-t border-[var(--reader-border)] bg-[var(--reader-bg)] p-0 text-[var(--reader-fg)] shadow-2xl shadow-black/20 open:flex backdrop:bg-transparent lg:inset-y-[var(--app-viewport-top)] lg:left-auto lg:right-0 lg:h-[var(--app-viewport-height)] lg:w-[min(50vw,760px)] lg:border-l lg:border-t-0"
          style={style}
        >
          <header className="flex min-h-12 shrink-0 items-center justify-between border-b border-[var(--reader-border)] pl-[max(1.25rem,env(safe-area-inset-left))] pr-[max(1.25rem,env(safe-area-inset-right))]">
            <h2 className="min-w-0 flex-1 break-words py-2 pr-3 font-sans text-sm font-semibold">
              {title}
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="flex h-11 shrink-0 items-center gap-2 rounded-md px-2 text-sm text-[var(--reader-fg-soft)] hover:bg-[var(--reader-chip)] lg:h-8"
            >
              <span className="lg:hidden">Back to passage</span>
              <span className="hidden lg:inline">Close</span>
              <X size={16} aria-hidden />
            </button>
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pl-[max(1.25rem,env(safe-area-inset-left))] pr-[max(1.25rem,env(safe-area-inset-right))] pb-[env(safe-area-inset-bottom)] pt-5 lg:pl-[max(2rem,env(safe-area-inset-left))] lg:pr-[max(2rem,env(safe-area-inset-right))]">
            {children}
          </div>
        </dialog>,
        document.body,
      );
}
