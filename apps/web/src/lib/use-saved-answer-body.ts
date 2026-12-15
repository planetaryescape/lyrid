"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import type { Id } from "@marginalia/backend/convex/_generated/dataModel";
import { useConvex } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { useOffline } from "./offline/context";
import {
  applyThreadOverlay,
  isOfflineTempId,
  pendingAnswer,
  threadPreview,
} from "./offline/overlay";

export type SavedAnswerBody = NonNullable<
  FunctionReturnType<typeof api.companionThreads.getBody>
> & { reopenedOffline?: boolean };

/** One chosen answer, never a batch. A late request cannot reopen a folded
 * card, replace a newer selection, or open in another article/book part. */
export function useSavedAnswerBody(
  scope: { articleId: Id<"articles">; unitIndex?: number },
  onOpen: (body: SavedAnswerBody) => void,
) {
  const convex = useConvex();
  const { status, outbox, getArticle, getBookUnit } = useOffline();
  const { articleId, unitIndex } = scope;
  const scopeKey = `${articleId}:${unitIndex ?? ""}`;
  const epoch = useRef(0);
  const scopeRef = useRef({ ...scope, key: scopeKey });
  useLayoutEffect(() => {
    if (scopeRef.current.key !== scopeKey) {
      epoch.current++;
      scopeRef.current = { articleId, unitIndex, key: scopeKey };
    }
  }, [articleId, unitIndex, scopeKey]);
  const onOpenRef = useRef(onOpen);
  useLayoutEffect(() => {
    onOpenRef.current = onOpen;
  }, [onOpen]);
  const mounted = useRef(false);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [requestScope, setRequestScope] = useState(scopeKey);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      epoch.current++;
    };
  }, []);
  const cancel = useCallback(() => {
    epoch.current++;
    setPendingId(null);
    setError(null);
  }, []);
  const open = useCallback(
    async (threadId: Id<"companionThreads">) => {
      const request = ++epoch.current;
      const requestedScope = scopeRef.current;
      setRequestScope(requestedScope.key);
      setPendingId(threadId);
      setError(null);
      const current = () =>
        mounted.current &&
        epoch.current === request &&
        scopeRef.current.key === requestedScope.key;
      const loadOfflineBody = async () => {
        const record = await getArticle(requestedScope.articleId);
        const source =
          record?.isBook && requestedScope.unitIndex !== undefined
            ? await getBookUnit(
                requestedScope.articleId,
                requestedScope.unitIndex,
              )
            : record;
        const found = applyThreadOverlay(
          source?.threads ?? [],
          outbox,
          requestedScope.articleId,
          requestedScope.unitIndex,
        ).find((thread) => thread._id === threadId);
        if (
          !found ||
          found.articleId !== requestedScope.articleId ||
          found.unitIndex !== requestedScope.unitIndex
        )
          return null;
        return {
          _id: threadId,
          articleId: requestedScope.articleId,
          answerId: found.answerId,
          mode: found.mode,
          selection: found.selection,
          question: found.question,
          paragraphIndex: found.paragraphIndex,
          occurrence: found.occurrence,
          paragraphEnd: found.paragraphEnd,
          model: found.model,
          reopenedOffline: true,
          legacyOversized: false,
          unitIndex: found.unitIndex,
          annotation: threadPreview(found).annotation,
          turns: found.turns,
          keptAt: found.keptAt,
          summaryDefinition: found.summaryDefinition,
          createdAt: found.createdAt,
          updatedAt: found.updatedAt,
        } satisfies SavedAnswerBody;
      };
      try {
        const pending = pendingAnswer(
          outbox,
          threadId,
          requestedScope.articleId,
          requestedScope.unitIndex,
        );
        const localOnly =
          status.isOfflineMode ||
          isOfflineTempId(threadId) ||
          pending?.type === "answer.remove" ||
          pending?.type === "answer.keep";
        let body: SavedAnswerBody | null =
          localOnly || pending ? await loadOfflineBody() : null;
        if (current() && !body && !localOnly) {
          body = await convex.query(api.companionThreads.getBody, { threadId });
          if (body && pending?.type === "answer.update") {
            body = {
              ...body,
              turns: pending.turns,
              model: pending.model ?? body.model,
              updatedAt: pending.createdAt,
              reopenedOffline: true,
            };
          }
        }
        if (!current()) return;
        if (
          body &&
          body.articleId === requestedScope.articleId &&
          body.unitIndex === requestedScope.unitIndex
        )
          onOpenRef.current(body);
        else setError("This answer is no longer available.");
      } catch {
        const cached = await loadOfflineBody().catch(() => null);
        if (!current()) return;
        if (cached) {
          onOpenRef.current(cached);
        } else {
          setError("Couldn't load the answer. Try opening it again.");
        }
      } finally {
        if (current()) setPendingId(null);
      }
    },
    [convex, status.isOfflineMode, outbox, getArticle, getBookUnit],
  );
  return {
    open,
    cancel,
    pendingId: requestScope === scopeKey ? pendingId : null,
    error: requestScope === scopeKey ? error : null,
  };
}
