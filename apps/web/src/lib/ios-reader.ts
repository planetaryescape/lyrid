import { countWords, pageSourceKey } from "@marginalia/backend/reading-pages";
import type { ConvexReactClient } from "convex/react";
import { useConvex, useConvexAuth } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { Value } from "convex/values";
import { useEffect, useSyncExternalStore } from "react";
import { abortable } from "./abortable";
import { readerPaths } from "./ios-reader-paths";
import { modelName } from "./models";

const PREPARE_SOURCE_ELEMENTS = [
  "a",
  "abbr",
  "address",
  "article",
  "aside",
  "b",
  "bdi",
  "bdo",
  "blockquote",
  "br",
  "caption",
  "cite",
  "code",
  "data",
  "dd",
  "del",
  "details",
  "dfn",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "i",
  "ins",
  "kbd",
  "li",
  "main",
  "mark",
  "nav",
  "ol",
  "p",
  "pre",
  "q",
  "rp",
  "rt",
  "ruby",
  "s",
  "samp",
  "section",
  "small",
  "span",
  "strong",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "time",
  "tr",
  "u",
  "ul",
  "var",
  "wbr",
];

type SanitizingElement = HTMLDivElement & {
  setHTML: (
    html: string,
    options?: {
      sanitizer?: { elements?: string[]; attributes?: string[] };
    },
  ) => void;
};

async function parseSanitizedHtml(raw: string): Promise<ParentNode> {
  if (typeof Element !== "undefined" && "setHTML" in Element.prototype) {
    const container = document.createElement(
      "div",
    ) as unknown as SanitizingElement;
    container.setHTML(raw, {
      sanitizer: {
        elements: PREPARE_SOURCE_ELEMENTS,
        attributes: [],
      },
    });
    return container;
  }
  const { sanitizeHtml } = await import("./sanitize");
  const template = document.createElement("template");
  template.innerHTML = sanitizeHtml(raw);
  return template.content;
}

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
      readingAccount?: {
        postMessage: (value: string | { deleted: string }) => void;
      };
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
  loadCompanion = () => import("./companion"),
): ReaderCall {
  return async (owner, kind, path, args, signal, onProgress) => {
    if (!active() || !readerPaths[kind]?.has(path))
      throw new Error("Unknown reading request");
    if (
      path === "library:find" ||
      path === "library:search" ||
      path === "library:ask" ||
      path === "companion:respond"
    ) {
      const requestSignal = signal ?? new AbortController().signal;
      const current = async () => {
        requestSignal.throwIfAborted();
        if (!active()) throw new Error("Account changed");
        const connection = await abortable(
          client.query(identity, {}),
          AbortSignal.any([requestSignal, AbortSignal.timeout(6000)]),
        );
        if (owner !== connection || !active())
          throw new Error("Account changed");
        requestSignal.throwIfAborted();
      };
      const loadTransport = async () =>
        (await import("./reader-transport")).checkedReaderTransport(current);
      if (path === "library:find" || path === "library:search") {
        await current();
        const transport = await loadTransport();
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
      const { includeModel, ...request } = args;
      requestSignal.throwIfAborted();
      let tools: [
        Awaited<ReturnType<typeof loadTransport>>,
        Awaited<ReturnType<typeof loadCompanion>>,
      ];
      try {
        tools = await abortable(
          Promise.all([loadTransport(), loadCompanion()]),
          AbortSignal.any([requestSignal, AbortSignal.timeout(6000)]),
        );
      } catch (error) {
        if (
          path === "companion:respond" &&
          includeModel === true &&
          active() &&
          !requestSignal.aborted
        )
          return { text: "", unavailable: true };
        throw error;
      }
      const [
        transport,
        { streamFromConvex, canAnswerLocally, ReaderRequestError },
      ] = tools;
      let reply = "";
      let model: string | null = null;
      try {
        await current();
        await streamFromConvex(
          path === "library:ask" ? "/api/library" : "/api/companion",
          request,
          {
            signal: requestSignal,
            transport,
            onModel: (value) => {
              model = value;
              if (value && active() && !requestSignal.aborted)
                onProgress?.({ model: value, modelName: modelName(value) });
            },
            onText: (chunk) => {
              reply += chunk;
              if (active() && !requestSignal.aborted)
                onProgress?.({ text: chunk });
            },
          },
        );
        await current();
        if (path === "library:ask") return { text: reply.trim() };
        if (!reply.trim()) throw new Error("No answer returned");
        return includeModel ? { text: reply, model } : reply;
      } catch (error) {
        if (path === "library:ask") {
          if (error instanceof ReaderRequestError && error.code) {
            await current();
            return { problem: error.message };
          }
          throw error;
        }
        if (
          includeModel &&
          !reply &&
          active() &&
          !requestSignal.aborted &&
          ((error instanceof Error && canAnswerLocally(error)) ||
            (error instanceof DOMException && error.name === "TimeoutError"))
        ) {
          return {
            text: "",
            unavailable: true,
            planPaused:
              error instanceof ReaderRequestError &&
              error.code === "chatgpt_usage_limit"
                ? true
                : undefined,
          };
        }
        if (error instanceof ReaderRequestError && error.code)
          throw Object.assign(new Error(error.message), {
            data: error.message,
          });
        throw error;
      }
    }
    let result: unknown;
    const readOnlyAction =
      kind === "action" &&
      (path === "actions/ideaNeighbours:similar" ||
        path === "actions/ideaNeighbours:warm");
    if (kind === "query" || readOnlyAction) {
      signal?.throwIfAborted();
      const identityCheck = client.query(identity, {});
      const request =
        kind === "query"
          ? client.query(makeFunctionReference<"query">(path), args)
          : client.action(makeFunctionReference<"action">(path), args);
      request.catch(() => {});
      const who = await identityCheck;
      if (owner !== who || !active()) throw new Error("Account changed");
      signal?.throwIfAborted();
      result = await request;
      signal?.throwIfAborted();
    } else {
      if (owner !== (await client.query(identity, {})) || !active())
        throw new Error("Account changed");
      signal?.throwIfAborted();
      if (
        (path === "providerCredentials:save" ||
          path === "speechConnections:connect") &&
        args.allowProcessing !== true
      ) {
        const message =
          "Update Marginalia to choose what you share with this service.";
        throw Object.assign(new Error(message), { data: message });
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
        const root = await parseSanitizedHtml(contentHtml || content || "");
        const blocks =
          "p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, figcaption";
        const leaves = Array.from(root.querySelectorAll(blocks)).filter(
          (el) => !el.querySelector(blocks) && el.textContent?.trim(),
        );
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
      result =
        kind === "action"
          ? await client.action(makeFunctionReference<"action">(path), args)
          : await client.mutation(
              makeFunctionReference<"mutation">(path),
              args,
            );
    }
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
    if (
      path === "summaries:getByArticle" &&
      result &&
      typeof result === "object"
    )
      return named(result as Record<string, unknown>);
    if (
      (path === "speech:clip" ||
        path === "speech:sample" ||
        path === "speechConnections:connect") &&
      result instanceof ArrayBuffer
    ) {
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

const staticPage = () => () => {};

export function useNativeReader() {
  return useSyncExternalStore(
    staticPage,
    () => {
      const host: ReaderWindow = window;
      return Boolean(host.webkit?.messageHandlers?.readingAccount);
    },
    () => false,
  );
}

export function notifyAccountDeleted(deleted: string) {
  const host: ReaderWindow = window;
  if (deleted)
    host.webkit?.messageHandlers?.readingAccount?.postMessage({ deleted });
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
    const host: ReaderWindow = window;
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
