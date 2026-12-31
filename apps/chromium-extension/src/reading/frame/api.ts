import {
  type AskInput,
  apiErrorSchema,
  type KeepInput,
  type KeptAnswer,
  keptAnswerSchema,
  type LookupInput,
  type NoteInput,
  type Reading,
  type ReadingNote,
  readingNoteSchema,
  readingSchema,
  type Turn,
  writingStatusSchema,
} from "@lyrid/capture/reading";
import { Result, Schema } from "effect";
import type { ReadingSession } from "../bridge";
import { readAfterWrites, write } from "./writes";

export class ReadingApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly noteId?: string;
  constructor(status: number, code: string, message: string, noteId?: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.noteId = noteId;
  }
}

const workSchema = Schema.Struct({ status: writingStatusSchema });
const passageNoteSchema = Schema.Struct({
  noteId: readingNoteSchema.fields.id,
});

const CONVERSATION_TURNS = 31;
export const conversationFull = (turns: readonly Turn[]) =>
  turns.length + 2 > CONVERSATION_TURNS;

const urlFor = (s: ReadingSession, path: string) =>
  `${s.origin.replace(/\/$/, "")}/api/v1/articles/${encodeURIComponent(s.articleId)}${path}`;

async function call(
  s: ReadingSession,
  path: string,
  method: string,
  fallback: string,
  opts?: { body?: unknown; signal?: AbortSignal },
): Promise<Response> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${s.token}`,
  };
  let body: string | undefined;
  if (opts?.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(opts.body);
  }
  const changesReading =
    method !== "GET" && path !== "/ask" && path !== "/lookups";
  const request = () =>
    fetch(urlFor(s, path), {
      method,
      headers,
      body,
      signal: opts?.signal,
      keepalive: changesReading && (body?.length ?? 0) < 16_000,
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
  let res: Response;
  try {
    res = await (changesReading ? write(request) : request());
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ReadingApiError(0, "network_error", fallback);
  }
  if (res.ok) return res;
  let parsedError: ReadingApiError | null = null;
  try {
    const parsed = Schema.decodeUnknownResult(apiErrorSchema)(await res.json());
    if (Result.isSuccess(parsed)) {
      parsedError = new ReadingApiError(
        res.status,
        parsed.success.code,
        parsed.success.error,
        parsed.success.noteId,
      );
    }
  } catch {
    parsedError = null;
  }
  if (parsedError) throw parsedError;
  const byStatus: Record<number, [string, string]> = {
    403: [
      "reading_access_needed",
      "Lyrid needs your permission to show notes and answers here.",
    ],
    409: ["no_service", "Connect a service in Lyrid to use this feature."],
    429: [
      "rate_limited",
      "Too many requests right now. Try again in a moment.",
    ],
  };
  const mapped = byStatus[res.status];
  throw new ReadingApiError(
    res.status,
    mapped ? mapped[0] : "request_failed",
    mapped ? mapped[1] : fallback,
  );
}

async function decode<A>(
  res: Response,
  schema: Schema.Decoder<A, never>,
  fallback: string,
): Promise<A> {
  const parsed = Schema.decodeUnknownResult(schema)(
    await res.json().catch(() => null),
  );
  if (Result.isFailure(parsed)) {
    throw new ReadingApiError(500, "invalid_response", fallback);
  }
  return parsed.success;
}

export const fetchReading = (s: ReadingSession): Promise<Reading> =>
  readAfterWrites(async () =>
    decode(
      await call(
        s,
        "/reading",
        "GET",
        "Could not load reading tools for this page.",
      ),
      readingSchema,
      "Lyrid returned unexpected reading data.",
    ),
  );

export async function streamAsk(
  s: ReadingSession,
  input: AskInput,
  options: { signal: AbortSignal; onChunk: (chunk: string) => void },
): Promise<string> {
  const res = await call(
    s,
    "/ask",
    "POST",
    "Could not get an answer right now.",
    {
      body: input,
      signal: options.signal,
    },
  );
  if (!res.body) {
    const text = await res.text();
    if (text) options.onChunk(text);
    return text;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let full = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      if (chunk) {
        full += chunk;
        options.onChunk(chunk);
      }
    }
    const tail = decoder.decode();
    if (tail) {
      full += tail;
      options.onChunk(tail);
    }
    return full;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    if (err instanceof ReadingApiError) throw err;
    throw new ReadingApiError(
      0,
      "stream_interrupted",
      "Connection interrupted before the answer finished.",
    );
  } finally {
    reader.releaseLock();
  }
}

export const requestWork = async (
  s: ReadingSession,
  kind: "summary" | "margin",
  body?: { ifDeferred: true },
) => {
  const fallback = `Could not start ${kind === "summary" ? "the summary" : "margin notes"}.`;
  return decode(
    await call(s, `/${kind}`, "POST", fallback, body ? { body } : undefined),
    workSchema,
    fallback,
  );
};

export const patchMarginNote = async (
  s: ReadingSession,
  noteId: string,
  body: { viewed: true } | { dismissed: boolean },
) => {
  await call(
    s,
    `/margin/${encodeURIComponent(noteId)}`,
    "PATCH",
    "Could not update that margin note.",
    { body },
  );
};

export const createPassageNote = async (
  s: ReadingSession,
  body: {
    text: string;
    prefix?: string;
    suffix?: string;
    note: string;
    clientKey: string;
    highlightId?: string;
  },
) =>
  decode(
    await call(s, "/notes", "POST", "Could not save your note.", { body }),
    passageNoteSchema,
    "Could not read the saved note.",
  );

export const createReadingNote = async (
  s: ReadingSession,
  body: NoteInput,
): Promise<ReadingNote> =>
  decode(
    await call(s, "/reading-notes", "POST", "Could not save your note.", {
      body,
    }),
    readingNoteSchema,
    "Could not read the saved note.",
  );

export const updateReadingNote = async (
  s: ReadingSession,
  noteId: string,
  note: string,
): Promise<ReadingNote> =>
  decode(
    await call(
      s,
      `/reading-notes/${encodeURIComponent(noteId)}`,
      "PATCH",
      "Could not save your changes.",
      { body: { note } },
    ),
    readingNoteSchema,
    "Could not read the updated note.",
  );

export const deleteReadingNote = async (s: ReadingSession, noteId: string) => {
  await call(
    s,
    `/reading-notes/${encodeURIComponent(noteId)}`,
    "DELETE",
    "Could not delete that note.",
  );
};

export const keepItem = async (
  s: ReadingSession,
  body: KeepInput,
): Promise<KeptAnswer> =>
  decode(
    await call(s, "/kept", "POST", "Could not keep that right now.", { body }),
    keptAnswerSchema,
    "Could not read the kept item.",
  );

export const removeKept = async (s: ReadingSession, keptId: string) => {
  await call(
    s,
    `/kept/${encodeURIComponent(keptId)}`,
    "DELETE",
    "Could not remove that kept item.",
  );
};

export const recordLookup = async (
  s: ReadingSession,
  body: LookupInput,
): Promise<boolean> => {
  try {
    await call(s, "/lookups", "POST", "Could not record lookup.", { body });
    return true;
  } catch {
    return false;
  }
};

export function prepareAskTurns(
  turns: Turn[],
  questionText?: string,
  retry = false,
) {
  let history = turns;
  let question = questionText;
  if (retry) {
    const asked = turns.findLastIndex((turn) => turn.role === "user");
    question = turns[asked]?.content;
    history = turns.slice(0, Math.max(asked, 0));
  }
  return {
    history,
    question,
    nextTurns: [
      ...history,
      ...(question ? [{ role: "user" as const, content: question }] : []),
      { role: "assistant" as const, content: "" },
    ],
  };
}

export function cutOffTurns(before: Turn[], shown: Turn[], retry: boolean) {
  const last = shown.at(-1)?.content.trim();
  return retry && (!last || before.at(-1)?.content.trim()) ? before : shown;
}
