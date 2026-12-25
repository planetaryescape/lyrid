import { beforeEach, describe, expect, it } from "vitest";
import {
  dropFromDeskPlace,
  forgetDeskPlace,
  recallDeskPlace,
  rememberDeskPlace,
} from "./desk-memory";
import type { Card } from "./use-suggestion-deck";

// SAFETY: the memory only reads `_id`
const card = (id: string) => ({ _id: id }) as Card;
const deck = [card("a"), card("b"), card("c")];

describe("the desk's remembered place", () => {
  beforeEach(() =>
    rememberDeskPlace({ minutes: 5, head: deck, deck, index: 1 }),
  );

  it("is kept until it is forgotten", () => {
    expect(recallDeskPlace()).toMatchObject({ minutes: 5, index: 1 });
    forgetDeskPlace();
    expect(recallDeskPlace()).toBeUndefined();
  });

  it("moves on to the next card when the shown one is finished", () => {
    dropFromDeskPlace("b");
    expect(recallDeskPlace()?.deck).toEqual([card("a"), card("c")]);
    expect(recallDeskPlace()?.head).toEqual([card("a"), card("c")]);
    expect(recallDeskPlace()?.index).toBe(1);
  });

  it("stays on the shown card when an earlier one is removed", () => {
    dropFromDeskPlace("a");
    expect(recallDeskPlace()?.index).toBe(0);
  });
});
