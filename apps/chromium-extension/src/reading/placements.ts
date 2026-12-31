import type { PageMark } from "@lyrid/capture/contract";
import {
  decorate,
  forgetHighlight,
  markPassage,
  replaceMarks,
} from "../page-highlights";
import { type Passage, pageText } from "../selection";
import type { AnchoredItem } from "./bridge";

export class Placements {
  private items: AnchoredItem[] = [];
  private marks = new Map<string, PageMark>();
  private pending = new Map<string, PageMark | null>();
  private version = 0;
  private fromFrame = false;
  private emphasis: string | null = null;
  readonly passages = new Map<string, Passage>();
  constructor(private readonly moved: () => void) {}

  get notes() {
    return this.items;
  }
  get markIds() {
    return this.marks.keys();
  }
  fallback(marks: readonly PageMark[]) {
    if (this.fromFrame) return;
    this.marks = new Map(marks.map((mark) => [mark.id, mark]));
    void this.locate();
  }
  receive(items: AnchoredItem[]) {
    this.fromFrame = true;
    this.items = items.filter((item) => item.look.kind !== "mark");
    this.marks.clear();
    for (const { look, id, anchor } of items) {
      if (look.kind !== "mark") continue;
      const key = id.replace(/^mark:/, "");
      this.marks.set(key, {
        ...anchor,
        id: key,
        createdAt: 0,
        paragraphHash: anchor.paragraphHash ?? undefined,
        kind: look.mark,
        color: look.color,
      });
    }
    void this.locate();
  }
  emphasise(id: string | null) {
    this.emphasis = id;
    const passage = id && this.passages.get(id);
    decorate("emphasis", passage ? [passage.range] : []);
  }
  glance(range: Range) {
    decorate("emphasis", [range]);
    setTimeout(() => this.emphasise(this.emphasis), 2500);
  }
  async locate() {
    const version = ++this.version;
    const current = new Map(this.marks);
    for (const [id, mark] of this.pending) {
      if (mark) current.set(id, mark);
      else current.delete(id);
    }
    const marks = Array.from(current.values());
    const index = pageText();
    const found = await index.locateAll([
      ...marks,
      ...this.items.map((item) => item.anchor),
    ]);
    if (version !== this.version || index !== pageText()) return;
    this.passages.clear();
    replaceMarks(marks, found);
    marks.forEach((mark, i) => {
      const passage = found[i];
      if (passage) this.passages.set(`mark:${mark.id}`, passage);
    });
    const pencil: Range[] = [];
    this.items.forEach((item, i) => {
      const passage = found[marks.length + i];
      if (!passage) return;
      this.passages.set(item.id, passage);
      if (item.look.kind === "margin") pencil.push(passage.range);
    });
    decorate("pencil", pencil);
    this.emphasise(this.emphasis);
    this.moved();
  }
  optimistic(
    passage: Passage,
    id: string,
    kind: PageMark["kind"],
    color: NonNullable<PageMark["color"]>,
  ) {
    markPassage(passage, `pending:${id}`, kind, color);
    return (saved?: PageMark) => {
      forgetHighlight(`pending:${id}`);
      if (saved) this.commit(saved.id, saved, passage);
    };
  }
  change(id: string, passage: Passage, color?: PageMark["color"]) {
    if (this.pending.has(id)) return;
    const previous = this.marks.get(id);
    if (!previous) return;
    const next = color ? { ...previous, color } : null;
    this.pending.set(id, next);
    this.commit(id, next, passage);
    return (success: boolean) => {
      this.pending.delete(id);
      this.commit(id, success ? next : previous, passage);
    };
  }
  commit(id: string, mark: PageMark | null, passage?: Passage) {
    this.version++;
    if (!mark) {
      this.marks.delete(id);
      this.passages.delete(`mark:${id}`);
      forgetHighlight(id);
    } else {
      this.marks.set(id, mark);
      const live =
        passage &&
        !passage.range.collapsed &&
        passage.range.commonAncestorContainer.isConnected
          ? pageText().read(passage.range)
          : null;
      if (
        passage &&
        live?.kind === "ok" &&
        live.quote.text === passage.quote.text
      ) {
        this.passages.set(`mark:${id}`, passage);
        markPassage(passage, id, mark.kind, mark.color);
      } else void this.locate();
    }
  }
  stop() {
    this.version++;
  }
}
