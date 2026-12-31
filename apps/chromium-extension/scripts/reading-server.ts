import type {
  KeptAnswer,
  MarkColor,
  Reading,
  ReadingMark,
  ReadingNote,
} from "@lyrid/capture/reading";
import { seeded } from "../fixtures/pages";

export type Stored = {
  id: string;
  title: string;
  url: string;
  readUrl: string;
  needsText?: boolean;
};
export type SavedHighlight = {
  articleId: string;
  id: string;
  text: string;
  kind: ReadingMark["kind"];
  color: MarkColor;
};
export type SavedNote = {
  id: string;
  articleId: string;
  note: string;
  text: string;
  highlightId: string;
};
export const privateText = "Private field observations at first light";
const dismissed = new Set<string>();
const viewed = new Set<string>();
const finished = new Set<string>();
const kept = new Map<string, KeptAnswer[]>();
const articles = new Map<string, ReadingNote[]>();
const missing = () =>
  Response.json({ code: "not_found", error: "No such item." }, { status: 404 });
const deleted = () => Response.json({ deleted: true });
const ok = () => Response.json({ ok: true });
const anchor = (text: string) => ({
  text,
  paragraphIndex: 0,
  occurrence: 0,
  paragraphHash: null,
});

export async function readingRoute(
  request: Request,
  saved: Map<string, Stored>,
  highlights: Map<string, SavedHighlight>,
  notes: Map<string, SavedNote>,
) {
  const url = new URL(request.url);
  const match = url.pathname.match(
    /^\/api\/v1\/articles\/([^/]+)\/(reading|ask|summary|margin|reading-notes|reading-marks|kept|lookups)(?:\/([^/]+))?$/,
  );
  if (!match) return;
  const [, id, route, item] = match;
  const page = [...saved.values()].find((page) => page.id === id);
  if (!page || !id) return missing();
  const kind = new URL(page.url).pathname.split("/pages/")[1];
  const fixture = kind ? seeded(kind) : null;
  const marks: ReadingMark[] = [...highlights.values()]
    .filter((mark) => mark.articleId === id)
    .map((mark) => ({
      id: mark.id,
      kind: mark.kind,
      color: mark.color,
      anchor: anchor(mark.text),
      createdAt: 100,
    }));
  const mine: ReadingNote[] = [...notes.values()]
    .filter((note) => note.articleId === id)
    .map((note) => ({
      id: note.id,
      body: note.note,
      formatted: false,
      anchor: anchor(note.text),
      markId: note.highlightId,
      marginNoteId: null,
      prompt: null,
      createdAt: 100,
      updatedAt: 100,
    }));
  const method = request.method;
  const body =
    method === "DELETE" || method === "GET"
      ? {}
      : await request.json().catch(() => ({}));
  const articleNotes = articles.get(id) ?? [];
  const answers = kept.get(id) ?? [];
  if (route === "reading") {
    if (method === "PATCH") {
      if (body.finished) finished.add(id);
      else finished.delete(id);
      return Response.json({ finished: finished.has(id) });
    }
    return Response.json({
      articleId: id,
      title: page.title,
      readUrl: page.readUrl,
      minutes: 7,
      finished: finished.has(id),
      answers: {
        available: true,
        settingsUrl: `${url.origin}/account/services`,
      },
      paragraphs: fixture?.paragraphs.map((text) => text.slice(0, 160)) ?? [],
      summary: {
        status: "ready",
        thesis: privateText,
        gist: "Only the author can read this.",
        flow: null,
        ideas: [],
        links: [],
      },
      margin: {
        status: "ready",
        settling: false,
        notes:
          fixture?.notes
            .filter((note) => !dismissed.has(note.id))
            .map((note) => ({ ...note, viewed: viewed.has(note.id) })) ?? [],
      },
      marks: fixture?.marks ?? marks,
      notes: [...mine, ...articleNotes],
      kept: answers,
    } satisfies Reading);
  }
  if (route === "reading-marks" && item) {
    const mark = highlights.get(item);
    if (mark?.articleId !== id) return missing();
    if (method === "DELETE") {
      highlights.delete(item);
      return deleted();
    }
    mark.color = body.color;
    return Response.json({
      id: item,
      kind: mark.kind,
      color: mark.color,
      anchor: anchor(mark.text),
      createdAt: 100,
    } satisfies ReadingMark);
  }
  if (route === "ask")
    return new Response(privateText, {
      headers: { "content-type": "text/plain", "x-companion-model": "fixture" },
    });
  if (route === "margin" && item) {
    if (body.viewed) viewed.add(item);
    if (body.dismissed) dismissed.add(item);
    else if (body.dismissed === false) dismissed.delete(item);
    return ok();
  }
  if (route === "margin" || route === "summary")
    return Response.json({ status: "ready" });
  if (route === "reading-notes") {
    const previous = [...notes].find(
      ([, note]) => note.id === item && note.articleId === id,
    );
    if (previous) {
      if (method === "DELETE") {
        notes.delete(previous[0]);
        return deleted();
      }
      previous[1].note = body.note;
      return Response.json({
        ...mine.find((note) => note.id === item),
        body: body.note,
      });
    }
    const noteId = item ?? `whole-${body.clientKey}`;
    const existing = articleNotes.find((note) => note.id === noteId);
    if (item && !existing) return missing();
    if (method === "DELETE") {
      articles.set(
        id,
        articleNotes.filter((note) => note.id !== item),
      );
      return deleted();
    }
    const note: ReadingNote = {
      id: noteId,
      body: body.note,
      formatted: false,
      anchor: null,
      markId: null,
      marginNoteId: body.marginNoteId ?? null,
      prompt: null,
      createdAt: 100,
      updatedAt: 100,
    };
    articles.set(id, [
      ...articleNotes.filter((note) => note.id !== noteId),
      note,
    ]);
    return Response.json(note, { status: item ? 200 : 201 });
  }
  if (route === "kept") {
    if (method === "DELETE") {
      kept.set(
        id,
        answers.filter((answer) => answer.id !== item),
      );
      return deleted();
    }
    const answer: KeptAnswer = {
      id: `keep-${body.answerId ?? body.marginNoteId}`,
      answerId: body.answerId ?? null,
      mode: body.mode ?? "explain",
      question: body.question ?? null,
      anchor: body.passage ? anchor(body.passage.text) : null,
      marginNoteId: body.marginNoteId ?? null,
      turns: body.turns ?? [],
      keptAt: 100,
    };
    kept.set(id, [
      ...answers.filter((entry) => entry.id !== answer.id),
      answer,
    ]);
    return Response.json(answer, { status: 201 });
  }
  return ok();
}
