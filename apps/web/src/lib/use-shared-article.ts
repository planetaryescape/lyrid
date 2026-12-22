"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { useEffect } from "react";

type Row<Name extends "marginNotes" | "highlights" | "notes" | "answers"> =
  FunctionReturnType<(typeof api.shares)[Name]>["page"][number];
export type SharedMarginNote = Row<"marginNotes">;
export type SharedNote = Row<"notes">;
export type SharedAnswer = Row<"answers">;
export type SharedHighlight = Row<"highlights">;
export type SharedPage = NonNullable<
  FunctionReturnType<typeof api.shares.open>
>;

const PAGE = { initialNumItems: 50 };

export function useEveryPage<
  Page extends { status: string; loadMore: (n: number) => void },
>(page: Page) {
  const { status, loadMore } = page;
  useEffect(() => {
    if (status === "CanLoadMore") loadMore(50);
  }, [status, loadMore]);
  return page;
}

export function useSharedArticle(token: string) {
  const shared = useQuery(api.shares.open, { token });
  const level = shared?.level;
  const margin = level && level !== "text" ? { token } : "skip";
  const own = level === "everything" ? { token } : "skip";
  return {
    shared,
    marginNotes: useEveryPage(
      usePaginatedQuery(api.shares.marginNotes, margin, PAGE),
    ).results,
    highlights: useEveryPage(
      usePaginatedQuery(api.shares.highlights, own, PAGE),
    ).results,
    notes: useEveryPage(usePaginatedQuery(api.shares.notes, own, PAGE)).results,
    answers: useEveryPage(usePaginatedQuery(api.shares.answers, own, PAGE))
      .results,
  };
}
