import { countWords, pageSourceKey } from "@marginalia/backend/reading-pages";
import type { ConvexReactClient } from "convex/react";
import { useConvex, useConvexAuth } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { Value } from "convex/values";
import { useEffect } from "react";
import { readerPaths } from "./ios-reader-paths";
import { modelName } from "./models";
import { sanitizeHtml } from "./sanitize";

type ReaderCall = (
  owner: string,
  kind: "query" | "mutation" | "action",
  path: string,
  args: Record<string, Value>,
  signal?: AbortSignal,
  onProgress?: (progress: {
    text?: string;
    model?: string;
    modelName?: string;
  }) => void,
) => Promise<unknown>;

type ReaderWindow = Window & {
  marginaliaReader?: ReaderCall;
  marginaliaGuest?: (details: Record<string, Value>) => Promise<unknown>;
  marginaliaRefused?: boolean;
  webkit?: {
    messageHandlers?: {
      readingAccount?: { postMessage: (value: string) => void };
    };
  };
};

const identity = makeFunctionReference<"query", Record<string, never>, string>(
  "readerBootstrap:readerKey",
);

const admitted = makeFunctionReference<"query">("auth:currentReader");
const requestAccess = makeFunctionReference<"mutation">("waitlist:request");

const named = (row: Record<string, unknown>) =>
  typeof row.model === "string"
    ? { ...row, modelName: modelName(row.model) }
    : row;

export function readingClient(
  client: Pick<ConvexReactClient, "query" | "mutation" | "action">,
  active: () => boolean,
): ReaderCall {
  return async (owner, kind, path, args, signal, onProgress) => {
    if (!active() || !readerPaths[kind]?.has(path))
      throw new Error("Unknown reading request");
    if (owner !== (await client.query(identity, {})) || !active())
      throw new Error("Account changed");
    signal?.throwIfAborted();
    if (
      path === "library:find" ||
      path === "library:search" ||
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
      if (path === "library:find" || path === "library:search") {
        if (typeof args.question !== "string" || !args.question.trim())
          throw new Error("Enter a topic");
        const { postTopicSearch } = await import("./topic-search-request");
        await current();
        try {
          const result = await postTopicSearch(
            path === "library:find" ? "find" : "search",
            args.question,
            requestSignal,
            transport,
          );
          await current();
          return result;
        } catch (thrown) {
          if (!(thrown instanceof Response)) throw thrown;
          const { readerRequestError } = await import("./companion");
          const error = await readerRequestError(thrown, requestSignal);
          throw error.code
            ? Object.assign(error, { data: error.message })
            : error;
        }
      }
      const { streamFromConvex, ReaderRequestError } = await import(
        "./companion"
      );
      await current();
      let reply = "";
      const onModel = (model: string | null) => {
        if (model) onProgress?.({ model, modelName: modelName(model) });
      };
      const onText = (chunk: string) => {
        reply += chunk;
        onProgress?.({ text: chunk });
      };
      if (path === "library:ask") {
        try {
          await streamFromConvex("/api/library", args, {
            signal: requestSignal,
            transport,
            onModel,
            onText,
          });
        } catch (error) {
          if (error instanceof ReaderRequestError && error.code)
            return { problem: error.message };
          throw error;
        }
        await current();
        return { text: reply.trim() };
      }
      try {
        await streamFromConvex("/api/companion", args, {
          signal: requestSignal,
          transport,
          onModel,
          onText,
        });
      } catch (error) {
        if (error instanceof ReaderRequestError && error.code)
          throw Object.assign(new Error(error.message), {
            data: error.message,
          });
        throw error;
      }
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
      return result.map(({ embedding: _embedding, ...row }) => named(row));
    }
    if (path === "summaries:getByArticle" && result) return named(result);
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
      host.marginaliaGuest = (details) =>
        client.mutation(requestAccess, details);
      if (signedOut) channel.postMessage("");
      return () => {
        delete host.marginaliaGuest;
      };
    }
    let active = true;
    const request = readingClient(client, () => active);
    async function connect() {
      host.marginaliaRefused = (await client.query(admitted, {})) === null;
      if (host.marginaliaRefused) throw new Error("No access");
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
