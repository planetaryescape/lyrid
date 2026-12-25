import Link from "next/link";
import type { ReactNode } from "react";
import { type LibraryItemKind, LibraryThumbnail } from "./library-row";

export function LibraryRowBody({
  href,
  title,
  excerpt,
  imageUrl,
  kind,
  meta,
  actions,
}: {
  href: string;
  title: string;
  excerpt?: string;
  imageUrl?: string;
  kind?: LibraryItemKind;
  meta: string;
  actions: ReactNode;
}) {
  return (
    <>
      <Link
        href={href}
        data-nav-item
        className="flex items-start gap-4 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--reader-focus)]"
      >
        <div className="min-w-0 flex-1">
          <span className="line-clamp-2 font-serif text-[17px] sm:text-[18px] leading-snug">
            {title}
          </span>
          {excerpt && (
            <span className="mt-1 line-clamp-2 text-[13.5px] leading-relaxed text-[var(--reader-fg-soft)]">
              {excerpt}
            </span>
          )}
        </div>
        <LibraryThumbnail imageUrl={imageUrl} kind={kind} title={title} />
      </Link>
      <div className="mt-2 flex items-center justify-between gap-3">
        <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--reader-muted)]">
          {meta}
        </span>
        {actions}
      </div>
    </>
  );
}
