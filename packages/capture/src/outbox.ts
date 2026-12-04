import { z } from "zod";
import {
  type Article,
  articleSchema,
  byteLength,
  type Receipt,
  receiptSchema,
  safeReadUrl,
} from "./contract";

export const MAX_ITEMS = 20;
export const MAX_OUTBOX_BYTES = 6_000_000;
export const MAX_ATTEMPTS = 6;

const pendingSchema = z.strictObject({
  kind: z.literal("pending"),
  article: articleSchema,
  binding: z.string().regex(/^[a-f0-9]{64}$/),
  attempts: z.number().int().min(0).max(MAX_ATTEMPTS),
  nextAt: z.number().int().nonnegative(),
  problem: z.enum([
    "none",
    "network",
    "rate",
    "auth",
    "rejected",
    "response",
    "exhausted",
  ]),
});
const savedSchema = z.strictObject({
  kind: z.literal("saved"),
  externalId: z.string(),
  title: z.string(),
  binding: z.string().regex(/^[a-f0-9]{64}$/),
  receipt: receiptSchema,
});
export const itemsSchema = z
  .array(z.discriminatedUnion("kind", [pendingSchema, savedSchema]))
  .max(MAX_ITEMS);
export type Item = z.infer<typeof itemsSchema>[number];
export type Pending = z.infer<typeof pendingSchema>;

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

export async function deliver(
  item: Pending,
  config: { readonly origin: string; readonly token: string },
  transport: typeof fetch,
  now: number,
  options: { readonly signal: AbortSignal },
): Promise<Delivery> {
  const nextAt = now + Math.min(3_600_000, 60_000 * 2 ** (item.attempts - 1));
  try {
    const response = await transport(`${config.origin}/api/v1/articles`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(item.article),
      redirect: "error",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: options.signal,
    });
    if (response.status === 401 || response.status === 403) {
      return { kind: "blocked", problem: "auth" };
    }
    if (response.status === 429) {
      const retry = response.headers.get("Retry-After") ?? "";
      const seconds = /^\d+$/.test(retry) ? Number(retry) * 1000 : Number.NaN;
      const date = Date.parse(retry);
      let deadline = nextAt;
      if (Number.isSafeInteger(seconds) && seconds >= 0) {
        if (!Number.isSafeInteger(now + seconds)) {
          return { kind: "blocked", problem: "response" };
        }
        deadline = Math.max(nextAt, now + seconds);
      } else if (Number.isFinite(date)) {
        deadline = Math.max(nextAt, date);
      }
      return { kind: "retry", problem: "rate", nextAt: deadline };
    }
    if (response.status === 408 || response.status >= 500) {
      return { kind: "retry", problem: "network", nextAt };
    }
    if (response.status !== 200 && response.status !== 201) {
      return { kind: "blocked", problem: "rejected" };
    }
    const reader = response.body?.getReader();
    if (!reader) return { kind: "blocked", problem: "response" };
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 8192) {
        await reader.cancel();
        return { kind: "blocked", problem: "response" };
      }
      chunks.push(chunk.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return { kind: "blocked", problem: "response" };
    }
    const parsed = receiptSchema.safeParse(raw);
    if (!parsed.success || !safeReadUrl(parsed.data, config.origin)) {
      return { kind: "blocked", problem: "response" };
    }
    return { kind: "saved", receipt: parsed.data };
  } catch {
    return { kind: "retry", problem: "network", nextAt };
  }
}
