"use client";
import { BookOpen } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { cn, formatReadTime } from "@/lib/utils";

export type LibraryItemKind = "book" | "pdf" | "article";
export type LibraryFilter = "all" | "articles" | "books";

const FILTERS: LibraryFilter[] = ["all", "articles", "books"];

/** Reads `?type=` from the URL; anything else is `"all"`. */
export function libraryFilterFromUrl(value: string | null): LibraryFilter {
  return FILTERS.find((item) => item === value) ?? "all";
}

/** Whether a library item belongs in the active type filter. */
export function matchesLibraryFilter(
  kind: LibraryItemKind | undefined,
  filter: LibraryFilter,
): boolean {
  if (filter === "all") return true;
  if (filter === "books") return kind === "book";
  return kind !== "book";
}

/** Allows only HTTPS (or same-origin root-relative) URLs for row thumbnails. */
export function safeThumbnailUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

const SAME_YEAR_DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
});

const OTHER_YEAR_DATE = new Intl.DateTimeFormat("en-US", {
  month: "short",
  year: "numeric",
});

/** Formats a publication timestamp concisely (e.g. "Oct 14" or "Oct 2025"). */
export function formatShortDate(
  timestamp: number | undefined,
  now = new Date(),
): string | undefined {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp))
    return undefined;
  if (timestamp <= 0) return undefined;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.getUTCFullYear() === now.getUTCFullYear()
    ? SAME_YEAR_DATE.format(date)
    : OTHER_YEAR_DATE.format(date);
}

export interface BookProgressSummary {
  finishedThrough: number;
  furthestUnit: number;
  unitCount: number;
}

/** Formats book length/progress concisely: "Part 4 of 21" when opened, else "21 parts". */
export function formatBookParts(
  progress?: BookProgressSummary,
  unitCount?: number,
): string | undefined {
  const total = progress?.unitCount ?? unitCount;
  if (!total || total <= 0) return undefined;
  const reached = progress
    ? Math.max(progress.furthestUnit, progress.finishedThrough)
    : -1;
  if (reached >= 0) {
    const part = Math.min(total, reached + 1);
    return `Part ${part} of ${total}`;
  }
  return `${total} ${total === 1 ? "part" : "parts"}`;
}

/** Builds a clean, deduplicated metadata string for an article, PDF, or book row. */
export function formatLibraryMeta(item: {
  kind?: LibraryItemKind;
  author?: string;
  source?: string;
  minutes?: number;
  estimatedReadMinutes?: number;
  bookUnitCount?: number;
  bookProgress?: BookProgressSummary;
  publishedAt?: number;
  reading?: boolean;
  extractionStatus?: string;
  annotationStatus?: string;
}): string {
  const parts: string[] = [];
  const pushUnique = (value: string | null | undefined) => {
    const trimmed = value?.trim();
    if (!trimmed) return;
    if (parts.some((p) => p.toLowerCase() === trimmed.toLowerCase())) return;
    parts.push(trimmed);
  };

  if (item.kind === "book") {
    pushUnique("Book");
    pushUnique(item.author);
    pushUnique(formatBookParts(item.bookProgress, item.bookUnitCount));
  } else {
    pushUnique(item.author);
    pushUnique(item.source);
    if (item.extractionStatus === "pending") {
      pushUnique("Fetching text…");
    } else if (item.extractionStatus === "failed") {
      pushUnique("Original link only");
    } else if (item.minutes) {
      pushUnique(`${item.minutes} min`);
    } else {
      pushUnique(formatReadTime(item.estimatedReadMinutes));
    }
    pushUnique(formatShortDate(item.publishedAt));
  }

  if (item.reading) pushUnique("Reading");
  if (item.annotationStatus === "pending") pushUnique("annotating");

  return parts.join(" · ");
}

/** Restrained OG/book-cover thumbnail with graceful failure fallback. */
export function LibraryThumbnail({
  imageUrl,
  kind,
  title,
}: {
  imageUrl?: string;
  kind?: LibraryItemKind;
  title: string;
}) {
  const [failed, setFailed] = useState(false);
  const src = safeThumbnailUrl(imageUrl);
  const isBook = kind === "book";

  if (src && !failed) {
    return (
      <div
        className={cn(
          "shrink-0 overflow-hidden bg-[var(--reader-chip)] ring-1 ring-[var(--reader-border)]",
          isBook
            ? "h-[68px] w-[48px] sm:h-[76px] sm:w-[54px] rounded-[4px]"
            : "h-[58px] w-[86px] sm:h-[66px] sm:w-[100px] rounded-[6px]",
        )}
      >
        <img
          src={src}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover"
        />
      </div>
    );
  }

  if (isBook) {
    return (
      <div
        aria-hidden="true"
        title={title}
        className="flex h-[68px] w-[48px] sm:h-[76px] sm:w-[54px] shrink-0 items-center justify-center rounded-[4px] bg-[var(--reader-chip)] text-[var(--reader-muted)] ring-1 ring-[var(--reader-border)]"
      >
        <BookOpen size={18} strokeWidth={1.5} />
      </div>
    );
  }

  return null;
}

/** Compact type filter pills (`All · Articles · Books`) preserving the active shelf URL param. */
export function LibraryTypeFilter({
  filter,
  hrefFor,
  bookCount,
}: {
  filter: LibraryFilter;
  hrefFor: (next: LibraryFilter) => string;
  bookCount?: number | null;
}) {
  const options: {
    id: LibraryFilter;
    label: string;
    count?: number | null;
  }[] = [
    { id: "all", label: "All" },
    { id: "articles", label: "Articles" },
    { id: "books", label: "Books", count: bookCount },
  ];

  return (
    <div
      role="navigation"
      aria-label="Filter by type"
      className="mt-3 flex flex-wrap items-center gap-1.5 text-[13px]"
    >
      {options.map((option) => {
        const active = option.id === filter;
        return (
          <Link
            key={option.id}
            href={hrefFor(option.id)}
            scroll={false}
            aria-current={active ? "true" : undefined}
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-3 py-1 transition-colors",
              active
                ? "bg-[var(--ink)] font-medium text-[var(--reader-bg)]"
                : "bg-[var(--reader-chip)] text-[var(--reader-fg-soft)] hover:text-[var(--reader-fg)]",
            )}
          >
            <span>{option.label}</span>
            {option.count != null && option.count > 0 && (
              <span
                className={cn(
                  "text-[11.5px] tabular-nums",
                  active
                    ? "text-[var(--reader-bg)]/80"
                    : "text-[var(--reader-muted)]",
                )}
              >
                {option.count}
              </span>
            )}
          </Link>
        );
      })}
    </div>
  );
}
