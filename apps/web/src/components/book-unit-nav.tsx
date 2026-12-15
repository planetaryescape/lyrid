"use client";
import * as Popover from "@radix-ui/react-popover";
import { List, Search, X } from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

interface OutlineUnit {
  title: string;
  minutes: number;
  chapter?: string;
}

type ContentsProps = {
  articleId: string;
  unitIndex: number;
  outline: readonly OutlineUnit[];
  epub?: boolean;
  summaries?: readonly (string | null)[];
};

function ContentsList({
  articleId,
  unitIndex,
  outline,
  epub,
  summaries,
  search = "",
  onSelect,
  listRef,
}: ContentsProps & {
  search?: string;
  onSelect?: () => void;
  listRef?: React.RefObject<HTMLOListElement | null>;
}) {
  const query = search.trim().toLocaleLowerCase();
  const rows = outline.flatMap((unit, index) => {
    if (
      query &&
      !unit.title.toLocaleLowerCase().includes(query) &&
      String(index + 1) !== query
    )
      return [];
    const current = index === unitIndex;
    return [
      <li key={`${index}:${unit.title}`}>
        <Link
          href={`/read/${articleId}?unit=${index}`}
          prefetch={false}
          onClick={(event) => {
            if (
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            )
              return;
            if (current && onSelect) event.preventDefault();
            onSelect?.();
          }}
          aria-current={current ? "page" : undefined}
          className="flex min-h-11 items-baseline justify-between gap-4 rounded-lg px-2.5 py-2.5 text-[var(--ink-soft)] hover:bg-[var(--reader-chip)] hover:text-[var(--ink)] aria-[current=page]:font-medium aria-[current=page]:bg-[var(--reader-chip)] aria-[current=page]:text-[var(--ink)]"
        >
          <span className="min-w-0 break-words">
            {!epub && (
              <span className="tabular-nums text-[var(--ink-muted)]">
                {index + 1}.{" "}
              </span>
            )}
            {unit.title || `Part ${index + 1}`}
            {epub && index > 0 && unit.title === outline[index - 1].title
              ? " (continued)"
              : ""}
            {summaries?.[index] && (
              <span className="mt-0.5 block text-[13px] font-normal leading-snug text-[var(--ink-muted)]">
                {summaries[index]}
              </span>
            )}
          </span>
          <span className="shrink-0 text-[12.5px] tabular-nums text-[var(--ink-muted)]">
            {unit.minutes} min
          </span>
        </Link>
      </li>,
    ];
  });
  if (!rows.length)
    return (
      <p role="status" className="p-3 text-[var(--ink-muted)]">
        No matching titles.
      </p>
    );
  return (
    <ol
      ref={listRef}
      className="min-h-0 max-h-[50dvh] overflow-y-auto overscroll-contain"
    >
      {rows}
    </ol>
  );
}

export function BookContents(props: ContentsProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const list = useRef<HTMLOListElement>(null);
  const place = `${props.unitIndex + 1} of ${props.outline.length}`;
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) setSearch("");
        setOpen(next);
      }}
    >
      <Popover.Trigger asChild>
        <button
          type="button"
          className="flex h-11 min-w-11 sm:h-9 items-center justify-center gap-2 px-2 rounded-md text-[var(--ink-soft)] hover:bg-[var(--reader-chip)] data-[state=open]:bg-[var(--reader-chip)]"
          aria-label={`Contents, ${place}`}
          title="Contents"
        >
          <List size={18} strokeWidth={1.5} aria-hidden />
          <span className="hidden sm:inline text-[13px] font-sans tabular-nums">
            {place}
          </span>
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="end"
          sideOffset={8}
          collisionPadding={12}
          aria-label="Contents"
          className="reader-menu z-50 flex max-h-[var(--radix-popover-content-available-height)] flex-col overflow-y-auto w-[min(22rem,calc(100vw-24px))] p-1.5 text-[14px] font-sans text-[var(--ink)] outline-none"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            const current = list.current?.querySelector<HTMLElement>(
              '[aria-current="page"]',
            );
            if (list.current && current) {
              current.focus({ preventScroll: true });
              list.current.scrollTop =
                current.getBoundingClientRect().top -
                list.current.getBoundingClientRect().top -
                list.current.clientHeight / 3;
            }
          }}
        >
          <div className="flex items-center gap-2 pl-2.5 pb-1">
            <h2 className="font-serif text-[21px]">Contents</h2>
            <span className="text-[13px] tabular-nums text-[var(--ink-muted)]">
              {place}
            </span>
            <Popover.Close
              aria-label="Close contents"
              className="ml-auto flex h-11 w-11 items-center justify-center rounded-lg hover:bg-[var(--reader-chip)]"
            >
              <X size={16} />
            </Popover.Close>
          </div>
          {props.outline.length > 10 && (
            <label className="mb-1 flex items-center gap-2 border-y border-[var(--reader-border)] px-2.5">
              <Search
                size={15}
                aria-hidden
                className="text-[var(--ink-muted)]"
              />
              <input
                type="search"
                aria-label="Find a chapter"
                placeholder="Find a chapter"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  if (list.current) list.current.scrollTop = 0;
                }}
                className="min-w-0 flex-1 bg-transparent py-2.5 text-base sm:text-sm"
              />
            </label>
          )}
          <ContentsList
            {...props}
            listRef={list}
            search={search}
            onSelect={() => {
              setOpen(false);
              setSearch("");
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

const LINK =
  "text-[var(--ink-soft)] underline decoration-[var(--pencil-rule)] underline-offset-[3px] hover:text-[var(--ink)]";

/**
 * The foot of a book's part: the way to the next one, and every part by name.
 * Navigating changes only `?unit=`, so the page keeps its toolbar and settings.
 */
export function BookUnitNav({
  articleId,
  unitIndex,
  outline,
  summaries,
  epub = false,
  onComplete,
  onAsk,
  finished,
}: ContentsProps & {
  onComplete?: () => void;
  onAsk?: () => void;
  finished?: boolean;
}) {
  const href = (index: number) => `/read/${articleId}?unit=${index}`;
  const next = outline[unitIndex + 1];
  const previous = outline[unitIndex - 1];
  const current = outline[unitIndex];
  const continuing = epub && next?.title === current?.title;
  const earlier = epub && previous?.title === current?.title;
  return (
    <nav
      aria-label={epub ? "Contents" : "Parts of this book"}
      className="mt-16 border-t border-[var(--reader-border)] pt-6 font-sans"
    >
      <p className="text-[11.5px] font-medium uppercase tracking-[0.08em] text-[var(--ink-muted)]">
        {epub
          ? current?.title || "Chapter"
          : `Part ${unitIndex + 1} of ${outline.length}`}
      </p>
      {next ? (
        <Link
          href={href(unitIndex + 1)}
          onNavigate={onComplete}
          className="group mt-3 block rounded-lg bg-[var(--reader-surface)] px-5 py-4 ring-1 ring-[var(--reader-border)] hover:ring-[var(--reader-border-strong)]"
        >
          <span className="block text-[12.5px] text-[var(--ink-muted)]">
            {epub
              ? continuing
                ? "Continue chapter"
                : "Next chapter"
              : "Next part"}{" "}
            · {next.minutes} min
          </span>
          <span className="mt-0.5 block font-serif text-[22px] leading-tight group-hover:underline group-hover:decoration-[var(--pencil-rule)] underline-offset-4">
            {next.title}
          </span>
        </Link>
      ) : (
        <p className="mt-3 text-[15px] text-[var(--ink-soft)]">
          {onComplete && !finished ? (
            <button type="button" className={LINK} onClick={onComplete}>
              Finish book
            </button>
          ) : (
            "That's the end of the book."
          )}
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[14.5px]">
        {previous && (
          <Link href={href(unitIndex - 1)} className={LINK}>
            {epub
              ? earlier
                ? "Earlier in chapter"
                : "Previous chapter"
              : "Previous part"}
          </Link>
        )}
        {onAsk && (
          <button
            type="button"
            className={cn(LINK, "hidden sm:inline-flex")}
            onClick={onAsk}
          >
            Ask about this book
          </button>
        )}
        <details className="group/parts open:w-full">
          <summary className={cn("cursor-pointer list-none", LINK)}>
            {epub ? "Contents" : `All ${outline.length} parts`}
          </summary>
          <div className="mt-3">
            <ContentsList
              {...{ articleId, unitIndex, outline, epub, summaries }}
            />
          </div>
        </details>
      </div>
    </nav>
  );
}
