"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { useQuery } from "convex/react";
import Link from "next/link";
import { AddSharedArticle } from "./add-shared-article";
import { textControl } from "./settings-controls";

export function AddSharedPage({ token }: { token: string }) {
  const card = useQuery(api.shares.card, { token });
  return (
    <main id="main-content" tabIndex={-1} className="auth-screen">
      <div className="w-full max-w-sm font-sans text-sm">
        <p className="mb-10 font-serif text-2xl">Lyrid</p>
        {card === undefined && <p role="status">Opening the article…</p>}
        {card === null && (
          <>
            <h1 className="mb-3 font-serif text-3xl">This link is off</h1>
            <Link href="/" className={textControl}>
              Go to your desk
            </Link>
          </>
        )}
        {card && (
          <>
            <h1 className="mb-3 font-serif text-3xl break-words">
              {card.title}
            </h1>
            <p className="mb-7 text-[var(--reader-muted)]">
              Your copy starts without the other reader’s notes and highlights.
            </p>
            <div className="flex flex-wrap items-center gap-4">
              <AddSharedArticle token={token} />
              <Link href={`/shared/${token}`} className={textControl}>
                Back to the shared article
              </Link>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
