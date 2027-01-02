import type { ArticleNote, LoadedArticle, Mark, Remark } from "./ArticleData";
import type { TextBlock } from "./ArticleContent";
import { firstText } from "../../firstText";

export const textBlocks = (article: LoadedArticle): ReadonlyArray<TextBlock> =>
  article.blocks.filter((block): block is TextBlock => block.kind === "text");

export function paragraphPlace(article: LoadedArticle, line: number) {
  const blocks = textBlocks(article);
  const found = blocks.findIndex((block) => block.index >= line);
  const at = found < 0 ? Math.max(0, blocks.length - 1) : found;
  const total = blocks.reduce((sum, block) => sum + block.text.length, 0);
  const before = blocks
    .slice(0, at)
    .reduce((sum, block) => sum + block.text.length, 0);
  return {
    number: blocks.length === 0 ? 0 : at + 1,
    count: blocks.length,
    share: total === 0 ? 0 : before / total,
  };
}

export function readMinutes(article: LoadedArticle) {
  if (article.unitIndex === null && article.minutes !== null)
    return Math.max(1, Math.ceil(article.minutes));
  const words = textBlocks(article).reduce(
    (sum, block) => sum + block.text.split(/\s+/).filter(Boolean).length,
    0,
  );
  return Math.max(1, Math.ceil(words / 210));
}

export function marksOn(block: TextBlock, marks: ReadonlyArray<Mark>) {
  return marks.filter(
    (mark) =>
      block.text.includes(mark.text) &&
      (mark.paragraphIndex === undefined ||
        mark.paragraphIndex === block.index ||
        mark.text === block.text),
  );
}

export const highlightsOn = (block: TextBlock, marks: ReadonlyArray<Mark>) =>
  marksOn(block, marks).filter((mark) => mark.kind !== "underline");

export const underlinesOn = (block: TextBlock, marks: ReadonlyArray<Mark>) =>
  marksOn(block, marks).filter((mark) => mark.kind === "underline");

export const notesOn = (
  block: TextBlock,
  notes: ReadonlyArray<ArticleNote>,
): ReadonlyArray<ArticleNote> =>
  notes.filter(
    (note) =>
      note.selectedText !== "" && block.text.includes(note.selectedText),
  );

export const remarksOn = (
  block: TextBlock,
  remarks: ReadonlyArray<Remark>,
): ReadonlyArray<Remark> =>
  remarks.filter(
    (remark) =>
      remark.wasDismissed !== true &&
      remark.anchorText !== "" &&
      block.text.includes(remark.anchorText),
  );

export function mapMatches(
  article: LoadedArticle,
  query: string,
  onlyMarked: boolean,
) {
  const needle = query.trim().toLocaleLowerCase();
  return textBlocks(article).filter((block) => {
    const notes = notesOn(block, article.notes);
    if (
      onlyMarked &&
      notes.length === 0 &&
      marksOn(block, article.marks).length === 0
    )
      return false;
    return (
      needle === "" ||
      [
        block.text,
        ...notes.map((note) => note.contentPlain),
        ...remarksOn(block, article.remarks).map((remark) => remark.content),
      ].some((words) => words.toLocaleLowerCase().includes(needle))
    );
  });
}

const kinds: Readonly<Record<string, readonly [string, string]>> = {
  tension: ["Tension", "pushback"],
  fallacy: ["Fallacy", "pushback"],
  assumption: ["Assumption", "pushback"],
  unsupported: ["Unsupported", "pushback"],
  other_explanation: ["Other explanation", "pushback"],
  strong_point: ["Strong point", "support"],
  crux: ["Crux", "support"],
  cross_reference: ["Connection", "connection"],
  context: ["Context", "connection"],
  question: ["Question", "connection"],
};

export function remarkLabel(remark: Remark) {
  const [name, family] = kinds[remark.type] ?? ["Note", ""];
  const label =
    remark.type === "fallacy" && remark.fallacyName
      ? `${name} · ${remark.fallacyName}`
      : name;
  const placeLabel = () => {
    if (remark.type === "cross_reference") {
      return remark.articleRefId ? "in your library" : "in your notes";
    }
    return remark.type === "question" ? "for you" : family;
  };
  const place = placeLabel();
  return { label, place };
}

export function sourceName(feed: string | undefined, url: string | null) {
  if (feed) return feed;
  const host = url ? /^https?:\/\/(?:www\.)?([^/?#:]+)/i.exec(url)?.[1] : null;
  return host ?? null;
}

export function findArrival(
  article: LoadedArticle,
  passage: {
    readonly quote?: string;
    readonly unit?: number;
    readonly paragraph?: number;
    readonly note?: string;
  },
) {
  if (passage.unit !== undefined && passage.unit !== article.unitIndex)
    return null;
  const note = article.notes.find((item) => item._id === passage.note);
  const quote = firstText(passage.quote, note?.selectedText)
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "");
  const holds = (block: TextBlock) =>
    quote === undefined || block.text.includes(quote);
  const blocks = textBlocks(article);
  const block =
    blocks.find((item) => item.index === passage.paragraph && holds(item)) ??
    (quote === undefined ? undefined : blocks.find(holds));
  return block === undefined
    ? null
    : {
        row: article.blocks.indexOf(block) + 1,
        index: block.index,
        note: note !== undefined,
      };
}
