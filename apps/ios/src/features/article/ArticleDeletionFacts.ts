import { Schema } from "effect";

export const DeletionPreview = Schema.Struct({
  highlights: Schema.Finite,
  userNotes: Schema.Finite,
  companionThreads: Schema.Finite,
  impressions: Schema.Finite,
  reflections: Schema.Finite,
  partial: Schema.Boolean,
  fromFeed: Schema.Boolean,
  inReader: Schema.Boolean,
  shared: Schema.optionalKey(Schema.NullOr(Schema.Boolean)),
});
export type DeletionPreview = typeof DeletionPreview.Type;

function list(items: ReadonlyArray<string>) {
  const last = items.at(-1) ?? "";
  if (items.length < 2) return last;
  const joiner = items.length === 2 ? " and " : ", and ";
  return `${items.slice(0, -1).join(", ")}${joiner}${last}`;
}

function marks(preview: DeletionPreview, unsent: number) {
  if (preview.partial)
    return "This also deletes all your highlights, notes, saved answers, rating and reflections in it.";
  const counts: ReadonlyArray<readonly [number, string]> = [
    [preview.highlights, "highlight"],
    [preview.userNotes, "note"],
    [preview.companionThreads, "saved answer"],
    [preview.reflections, "reflection"],
  ];
  const found = [
    ...counts
      .filter(([count]) => count > 0)
      .map(([count, name]) => `${count} ${name}${count === 1 ? "" : "s"}`),
    ...(preview.impressions > 0 ? ["your rating and comments"] : []),
  ];
  if (found.length > 0) return `This also deletes ${list(found)}.`;
  return unsent > 0 ? null : "You have no highlights or notes in it.";
}

function sources(preview: DeletionPreview) {
  const from = [
    ...(preview.fromFeed ? ["your feeds"] : []),
    ...(preview.inReader ? ["Readwise Reader"] : []),
  ];
  if (from.length === 0) return null;
  const kept = preview.inReader
    ? "The copy in Readwise Reader stays, with its highlights. "
    : "";
  return `${kept}Lyrid won’t add it again from ${list(from)}. You can still add its link yourself.`;
}

export function unsentFact(unsent: number) {
  if (unsent === 0) return null;
  return unsent === 1
    ? "1 change on this device was not sent yet. It is deleted too."
    : `${unsent} changes on this device were not sent yet. They are deleted too.`;
}

export function deletionFacts(
  preview: DeletionPreview,
  kind: string,
  unsent: number,
) {
  const waiting = unsentFact(unsent);
  return [
    `This permanently deletes the ${kind} from your library. You can’t undo it.`,
    marks(preview, unsent),
    preview.shared === true
      ? "Its share links stop working. Adding it again doesn’t bring them back."
      : null,
    waiting,
    ["Your reading time and the words you looked up stay.", sources(preview)]
      .filter((part) => part !== null)
      .join(" "),
  ]
    .filter((part) => part !== null)
    .join("\n\n");
}
