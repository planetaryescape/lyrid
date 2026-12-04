import { Schema } from "effect";
import {
  type Article,
  articleSchema,
  byteLength,
  type Receipt,
  receiptSchema,
} from "./contract";

export const MAX_ITEMS = 20;
export const MAX_OUTBOX_BYTES = 6_000_000;
export const MAX_ATTEMPTS = 6;

const bindingSchema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const pendingSchema = Schema.Struct({
  kind: Schema.Literal("pending"),
  article: articleSchema,
  binding: bindingSchema,
  attempts: Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: MAX_ATTEMPTS }),
  ),
  nextAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  problem: Schema.Literals([
    "none",
    "network",
    "rate",
    "auth",
    "rejected",
    "response",
    "exhausted",
  ]),
});
const savedSchema = Schema.Struct({
  kind: Schema.Literal("saved"),
  externalId: Schema.String,
  title: Schema.String,
  binding: bindingSchema,
  receipt: receiptSchema,
});
export const itemsSchema = Schema.Array(
  Schema.Union([pendingSchema, savedSchema]),
).check(Schema.isMaxLength(MAX_ITEMS));
export type Item = (typeof itemsSchema.Type)[number];
export type Pending = typeof pendingSchema.Type;

export function enqueue(
  items: readonly Item[],
  article: Article,
  binding: string,
): { ok: true; items: Item[] } | { ok: false; problem: "full" } {
  const next: Item[] = [
    ...items,
    {
      kind: "pending",
      article,
      binding,
      attempts: 0,
      nextAt: 0,
      problem: "none",
    },
  ];
  if (next.length > MAX_ITEMS || byteLength(next) > MAX_OUTBOX_BYTES) {
    return { ok: false, problem: "full" };
  }
  return { ok: true, items: next };
}

export function eligible(
  item: Item,
  binding: string,
  now: number,
): item is Pending {
  return (
    item.kind === "pending" &&
    item.binding === binding &&
    item.attempts < MAX_ATTEMPTS &&
    ["none", "network", "rate"].includes(item.problem) &&
    item.nextAt <= now
  );
}

export function beginAttempt(item: Pending, now: number): Pending {
  return {
    ...item,
    attempts: item.attempts + 1,
    nextAt: now + 60_000,
    problem: "network",
  };
}

export type Delivery =
  | { kind: "saved"; receipt: Receipt }
  | { kind: "retry"; problem: "network" | "rate"; nextAt: number }
  | { kind: "blocked"; problem: "auth" | "rejected" | "response" };

export function finishAttempt(item: Pending, delivery: Delivery): Item {
  if (delivery.kind === "saved") {
    return {
      kind: "saved",
      externalId: item.article.externalId,
      title: item.article.title,
      binding: item.binding,
      receipt: delivery.receipt,
    };
  }
  if (delivery.kind === "blocked") {
    return { ...item, problem: delivery.problem };
  }
  return { ...item, problem: delivery.problem, nextAt: delivery.nextAt };
}
