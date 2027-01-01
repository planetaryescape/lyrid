import { Match, Struct } from "effect";
import type { StoryId } from "../story/SwiftPrimitives";
import type { ArticleAccess, BookUnitAccess } from "../sync/NoteAccess";
import type {
  ParagraphNoteAcknowledgement,
  ParagraphNoteDecision,
} from "../sync/ParagraphNoteReconciliation";
import type { LocalAccountKey } from "./AccountKey";
import {
  AccountParagraphNoteReceipt,
  type AccountEpoch,
  type AccountParagraphNoteAction,
} from "./LibraryModels";

interface SentNote {
  readonly account: LocalAccountKey;
  readonly epoch: AccountEpoch;
  readonly storyId: StoryId;
  readonly scope: ArticleAccess | BookUnitAccess;
  readonly quote: string;
  readonly decision: ParagraphNoteAcknowledgement["decision"];
}

export const makeLibraryNoteReceipts = () => {
  const pending = new Map<AccountParagraphNoteReceipt, SentNote>();
  const forget = (storyId: StoryId, paragraph: number) => {
    for (const [receipt, sent] of pending) {
      if (sent.storyId === storyId && sent.decision.paragraph === paragraph) {
        pending.delete(receipt);
      }
    }
  };
  return {
    clear: () => pending.clear(),
    get: (receipt: AccountParagraphNoteReceipt) => pending.get(receipt),
    forget,
    issue: (
      account: LocalAccountKey,
      epoch: AccountEpoch,
      storyId: StoryId,
      scope: ArticleAccess | BookUnitAccess,
      quote: string,
      decision: ParagraphNoteDecision,
    ): {
      readonly action: AccountParagraphNoteAction;
      readonly acknowledgement?: AccountParagraphNoteReceipt;
    } => {
      const action = Match.value(decision).pipe(
        Match.tagsExhaustive({
          Create: (value): AccountParagraphNoteAction => ({
            ...Struct.omit(value, ["story", "rows", "paragraph"]),
            earlier: [...value.earlier],
            selectedText: quote,
          }),
          Update: (value): AccountParagraphNoteAction =>
            Struct.omit(value, ["story", "rows", "paragraph"]),
          Remove: (value): AccountParagraphNoteAction =>
            Struct.omit(value, ["story", "rows", "paragraph"]),
          Settled: (): AccountParagraphNoteAction => ({ _tag: "Settled" }),
          Pending: (): AccountParagraphNoteAction => ({ _tag: "Pending" }),
          Uncertain: (): AccountParagraphNoteAction => ({ _tag: "Uncertain" }),
          Unplaced: (): AccountParagraphNoteAction => ({ _tag: "Unplaced" }),
        }),
      );
      if (
        decision._tag !== "Create" &&
        decision._tag !== "Update" &&
        decision._tag !== "Remove"
      ) {
        return { action };
      }
      const acknowledgement = AccountParagraphNoteReceipt.make(Symbol());
      const { story, ...sentDecision } = decision;
      pending.set(acknowledgement, {
        account,
        epoch,
        storyId,
        scope,
        quote,
        decision: {
          ...sentDecision,
          story: { sync: Struct.pick(story.sync, ["noteRows"]) },
        },
      });
      return { action, acknowledgement };
    },
  };
};
