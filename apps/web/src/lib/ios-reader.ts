import { countWords, pageSourceKey } from "@marginalia/backend/reading-pages";
import type { ConvexReactClient } from "convex/react";
import { useConvex, useConvexAuth } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { Value } from "convex/values";
import { useEffect } from "react";
import { sanitizeHtml } from "./sanitize";

const queries = new Set([
  "chatgpt:connection",
  "documentImports:latest",
  "citedArticles:byIds",
  "scriptureKeeps:page",
  "tags:articlesForTopic",
  "userNotes:getPreviewById",
  "ideaGraph:search",
  "ideaGraph:node",
  "ideaGraph:graph",
  "readwise:status",
  "feeds:removalPreview",
  "feedSuggestions:list",
  "feedPolling:status",
  "feeds:list",
  "dictionary:monthCount",
  "dictionary:page",
  "dictionary:senses",
  "dictionary:headwords",
  "dictionary:summary",
  "tagMerge:pending",
  "readingPages:overview",
  "readingHabits:readingLinger",
  "readingHabits:readingHabits",
  "stats:readingTopics",
  "stats:readingEngagement",
  "stats:readingRoom",
  "bible:translations",
  "userSettings:getSpeechVoice",
  "userSettings:getModels",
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
  "chatgpt:start",
  "chatgpt:complete",
  "chatgpt:disconnect",
  "library:ask",
  "library:find",
  "companion:respond",
  "actions/explainIdeaEdge:explain",
  "actions/ideaNeighbours:similar",
  "readwise:syncNow",
  "feeds:pollNow",
  "narration:prepare",
  "speech:clip",
  "actions/addArticleByUrl:add",
  "actions/bible:catalogue",
  "actions/bible:suggest",
  "actions/bible:openReading",
]);

const mutations = new Set([
  "documentImports:generateUploadUrl",
  "documentImports:start",
  "documentImports:dismiss",
  "scriptureKeeps:remove",
  "articles:archive",
  "lookups:record",
  "highlights:setColor",
  "readingPages:prepareSource",
  "ideaLinks:writeConnected",
  "ideaLinks:unlink",
  "ideaLinks:link",
  "feedSuggestions:keep",
  "feeds:remove",
  "feeds:toggleActive",
  "feeds:addBatch",
  "feeds:add",
  "dictionary:preparePage",
  "tagMerge:keepBoth",
  "tagMerge:accept",
  "readingPages:setGoal",
  "bible:setPreferences",
  "userSettings:setSpeechVoice",
  "userSettings:setModel",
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
    if (
      path === "library:find" ||
      path === "library:ask" ||
      path === "companion:respond"
    ) {
      const requestSignal = signal ?? new AbortController().signal;
      const current = async () => {
        requestSignal.throwIfAborted();
        if (
          !active() ||
          owner !== (await client.query(identity, {})) ||
          !active()
        )
          throw new Error("Account changed");
        requestSignal.throwIfAborted();
      };
      const { checkedReaderTransport } = await import("./reader-transport");
      const transport = checkedReaderTransport(current);
      if (path === "library:find") {
        if (typeof args.question !== "string" || !args.question.trim())
          throw new Error("Enter a topic");
        const { postTopicSearch } = await import("./topic-search-request");
        await current();
        const result = await postTopicSearch(
          "find",
          args.question,
          requestSignal,
          transport,
        );
        await current();
        return result;
      }
      const { streamFromConvex, ReaderRequestError } = await import(
        "./companion"
      );
      await current();
      let reply = "";
      if (path === "library:ask") {
        try {
          await streamFromConvex("/api/library", args, {
            signal: requestSignal,
            transport,
            onModel: () => {},
            onText: (chunk) => {
              reply += chunk;
            },
          });
        } catch (error) {
          if (error instanceof ReaderRequestError && error.code)
            return { problem: error.message };
          throw error;
        }
        await current();
        return { text: reply.trim() };
      }
      await streamFromConvex("/api/companion", args, {
        signal: requestSignal,
        transport,
        onModel: () => {},
        onText: (chunk) => {
          reply += chunk;
        },
      });
      await current();
      if (!reply.trim()) throw new Error("No answer returned");
      return reply;
    }
    if (path === "readingPages:prepareSource") {
      const { articleId, paragraphs, timeZone } = args;
      if (!Array.isArray(paragraphs)) return null;
      const source = await client.query(
        makeFunctionReference<"query">("readerBootstrap:get"),
        { articleId },
      );
      if (!source?.article || source.isBook) return null;
      const { content, contentHtml } = source.article;
      const template = document.createElement("template");
      template.innerHTML = sanitizeHtml(contentHtml || content || "");
      const blocks =
        "p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, figcaption";
      const leaves = Array.from(
        template.content.querySelectorAll(blocks),
      ).filter((el) => !el.querySelector(blocks) && el.textContent?.trim());
      const text = leaves.map((el) => el.textContent ?? "");
      const clean = (value: string) => value.trim().replace(/\s+/gu, " ");
      const native = paragraphs.map((value) => clean(String(value)));
      const nativeWords = native.map(() => 0);
      const nativeIndices: number[] = [];
      let cursor = 0;
      for (const [i, line] of text.entries()) {
        const normalized = clean(line);
        if (
          leaves[i]?.tagName === "H1" &&
          normalized === clean(source.article.title ?? "")
        ) {
          nativeIndices.push(-1);
          continue;
        }
        const index = native.indexOf(normalized, cursor);
        if (index < 0) return null;
        nativeIndices.push(index);
        nativeWords[index] = countWords(line);
        cursor = index + 1;
      }
      if (!cursor) return null;
      if (
        !active() ||
        owner !== (await client.query(identity, {})) ||
        !active()
      )
        throw new Error("Account changed");
      signal?.throwIfAborted();
      const prepared = await client.mutation(
        makeFunctionReference<"mutation">(path),
        {
          articleId,
          timeZone,
          sourceKey: pageSourceKey(content, contentHtml),
          paragraphWords: text.map(countWords),
        },
      );
      if (!active()) throw new Error("Account changed");
      return prepared?.sourceId
        ? { ...prepared, nativeIndices, nativeWords }
        : null;
    }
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
    if (path === "speech:clip" && result instanceof ArrayBuffer) {
      const bytes = new Uint8Array(result);
      let binary = "";
      for (let start = 0; start < bytes.length; start += 8192) {
        binary += String.fromCharCode(...bytes.subarray(start, start + 8192));
      }
      return btoa(binary);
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
