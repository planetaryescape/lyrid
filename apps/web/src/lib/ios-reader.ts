import type { ConvexReactClient } from "convex/react";
import { useConvex, useConvexAuth } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { Value } from "convex/values";
import { useEffect } from "react";

const queries = new Set([
  "bible:preferences",
  "lovedArticles:getDueForReview",
  "readerBootstrap:get",
  "readerBootstrap:progress",
  "sessions:getContinue",
  "suggestions:forWindow",
  "suggestions:moreForWindow",
  "suggestions:shortestUnread",
  "readingActivity:furthestPlace",
  "highlights:listByArticle",
  "highlights:listMine",
  "userNotes:listByArticle",
  "userNotes:listPreviews",
  "userNotes:getBody",
  "notesSearch:find",
  "annotations:listByArticle",
  "companionThreads:listKeptPreviews",
  "companionThreads:getBody",
  "companionThreads:listByArticle",
  "articleMetadata:headers",
  "articles:listUnread",
  "home:upNextPage",
  "titleSearch:matchTitles",
  "titleSearch:matchText",
  "books:get",
  "savedArticles:page",
  "savedArticles:isSaved",
  "lovedArticles:page",
  "lovedArticles:isLoved",
  "impressions:listRecent",
  "impressions:getByArticle",
]);

const actions = new Set([
  "actions/addArticleByUrl:add",
  "actions/bible:suggest",
  "actions/bible:openReading",
]);

const mutations = new Set([
  "lovedArticles:advanceReview",
  "lovedArticles:snooze",
  "sessions:create",
  "sessions:recordInteraction",
  "sessions:updateStatus",
  "articles:annotateAhead",
  "userNotes:create",
  "userNotes:update",
  "userNotes:remove",
  "highlights:create",
  "highlights:remove",
  "readingActivity:checkpoint",
  "books:recordProgress",
  "impressions:save",
  "lovedArticles:love",
  "lovedArticles:unlove",
  "savedArticles:save",
  "savedArticles:unsave",
  "articles:restore",
  "companionThreads:keep",
  "companionThreads:remove",
]);

type ReaderCall = (
  owner: string,
  kind: "query" | "mutation" | "action",
  path: string,
  args: Record<string, Value>,
  signal?: AbortSignal,
) => Promise<unknown>;

type ReaderWindow = Window & {
  marginaliaReader?: ReaderCall;
  webkit?: {
    messageHandlers?: {
      readingAccount?: { postMessage: (value: string) => void };
    };
  };
};

const identity = makeFunctionReference<"query", Record<string, never>, string>(
  "readerBootstrap:readerKey",
);

export function readingClient(
  client: Pick<ConvexReactClient, "query" | "mutation" | "action">,
  active: () => boolean,
): ReaderCall {
  return async (owner, kind, path, args, signal) => {
    const allowed =
      kind === "query"
        ? queries
        : kind === "mutation"
          ? mutations
          : kind === "action"
            ? actions
            : null;
    if (!active() || !allowed?.has(path))
      throw new Error("Unknown reading request");
    if (owner !== (await client.query(identity, {})) || !active())
      throw new Error("Account changed");
    signal?.throwIfAborted();
    const result =
      kind === "query"
        ? await client.query(makeFunctionReference<"query">(path), args)
        : kind === "action"
          ? await client.action(makeFunctionReference<"action">(path), args)
          : await client.mutation(
              makeFunctionReference<"mutation">(path),
              args,
            );
    if (!active()) throw new Error("Account changed");
    if (
      Array.isArray(result) &&
      [
        "userNotes:listByArticle",
        "highlights:listByArticle",
        "annotations:listByArticle",
        "companionThreads:listByArticle",
      ].includes(path)
    ) {
      return result.map(({ embedding: _embedding, ...row }) => row);
    }
    return result ?? null;
  };
}

export function confirmedSignOut(
  hasSession: boolean,
  pending: boolean,
  error: { status?: number } | null,
) {
  return !hasSession && !pending && (!error || error.status === 401);
}

export function IOSReader({ signedOut }: { signedOut: boolean }) {
  const client = useConvex();
  const { isAuthenticated, isLoading } = useConvexAuth();
  useEffect(() => {
    const host = window as ReaderWindow;
    const channel = host.webkit?.messageHandlers?.readingAccount;
    if (!channel || isLoading) return;
    if (!isAuthenticated) {
      if (signedOut) channel.postMessage("");
      return;
    }
    let active = true;
    const request = readingClient(client, () => active);
    async function connect() {
      const owner = await client.query(identity, {});
      if (!active) return;
      host.marginaliaReader = request;
      channel?.postMessage(owner);
    }
    let retry: number | undefined;
    function reconnect() {
      void connect().catch(() => {
        if (active) retry = window.setTimeout(reconnect, 5000);
      });
    }
    reconnect();
    return () => {
      active = false;
      window.clearTimeout(retry);
      if (host.marginaliaReader === request) delete host.marginaliaReader;
    };
  }, [client, isAuthenticated, isLoading, signedOut]);
  return null;
}
