import type { Card } from "@/lib/use-suggestion-deck";

/** Where the reader had got to on the desk when they left to read. */
export type DeskPlace = {
  minutes: number;
  head: Card[] | undefined;
  deck: Card[];
  index: number;
};

let place: DeskPlace | undefined;

export function rememberDeskPlace(next: DeskPlace): void {
  place = next;
}

export function recallDeskPlace(): DeskPlace | undefined {
  return place;
}

export function forgetDeskPlace(): void {
  place = undefined;
}

/** A finished or deleted article must not come back as the pick. */
export function dropFromDeskPlace(articleId: string): void {
  if (!place) return;
  const at = place.deck.findIndex((card) => card._id === articleId);
  const keep = (card: Card) => card._id !== articleId;
  place = {
    ...place,
    head: place.head?.filter(keep),
    deck: place.deck.filter(keep),
    index: at >= 0 && at < place.index ? place.index - 1 : place.index,
  };
}
