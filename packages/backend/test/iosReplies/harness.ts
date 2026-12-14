import type { Value } from "convex/values";
import { Window } from "happy-dom";
import { vi } from "vitest";
import { components } from "../../convex/_generated/api";
import * as aiModels from "../../convex/lib/aiModels";
import { ownerTest, TEST_ENCRYPTION_KEY } from "../owner";
import { CHATGPT_CLIENT, network } from "./network";

type Kind = "query" | "mutation" | "action";
type Args = Record<string, Value>;
type Bridge = (
  owner: string,
  kind: Kind,
  path: string,
  args: Args,
) => Promise<unknown>;

const bridge = import.meta.glob<{
  readingClient: (client: object, active: () => boolean) => Bridge;
}>("../../../../apps/web/src/lib/ios-reader.ts");

const page = new Window({ url: "https://marginalia.example.com" });

export const OWNER = "default_user";

function randomness() {
  let seed = 20260504;
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const fill = <T extends ArrayBufferView | null>(target: T) => {
    if (target) {
      const bytes = new Uint8Array(
        target.buffer,
        target.byteOffset,
        target.byteLength,
      );
      for (let i = 0; i < bytes.length; i++)
        bytes[i] = Math.floor(next() * 256);
    }
    return target;
  };
  vi.spyOn(Math, "random").mockImplementation(next);
  vi.spyOn(crypto, "getRandomValues").mockImplementation(fill);
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => {
    const hex = Array.from(fill(new Uint8Array(16)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
  });
}

export function settings() {
  for (const [name, value] of Object.entries({
    PROVIDER_KEYS_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    OPENROUTER_API_KEY: "",
    SITE_URL: "https://marginalia.example.com",
    YOUVERSION_READING_ENABLED: "true",
    YOUVERSION_APP_KEY: "sample-youversion-key",
    CHATGPT_PLAN_ENABLED: "true",
    CHATGPT_CLIENT_ID: CHATGPT_CLIENT,
    CHATGPT_REDIRECT_URI: "https://marginalia.example.com/api/chatgpt/callback",
    CHATGPT_CLIENT_SECRET: "",
    CHATGPT_HOST_ID: "",
  }))
    vi.stubEnv(name, value);
}

export function at(day: string, time: string) {
  vi.setSystemTime(new Date(`${day}T${time}:00Z`));
}

export async function staySignedIn(
  t: Pick<Awaited<ReturnType<typeof ownerTest>>, "mutation">,
  email: string,
) {
  await t.mutation(components.betterAuth.adapter.updateOne, {
    input: {
      model: "session",
      where: [{ field: "token", value: `fixture-session-token-${email}` }],
      update: { expiresAt: Date.parse("2027-01-01T00:00:00Z") },
    },
  });
}

async function inPage<T>(work: () => Promise<T>) {
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", page.document);
  try {
    return await work();
  } finally {
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("document", undefined);
  }
}

export async function sampleAccount(
  modules: Record<string, () => Promise<unknown>>,
) {
  settings();
  randomness();
  at("2026-05-04", "08:00");
  const t = await ownerTest(modules);
  await staySignedIn(t, "owner@example.com");
  const net = await network((path, init) => t.fetch(path, init));
  const write = vi.spyOn(aiModels, "generateObjectWithFallback");
  const [{ readingClient }] = await inPage(() =>
    Promise.all(Object.values(bridge).map((load) => load())),
  );
  let owner = OWNER;
  let send = readingClient(t, () => true);
  const replies: Record<string, unknown> = {};

  async function call<T = string>(kind: Kind, path: string, args: Args = {}) {
    return (await send(owner, kind, path, args)) as T;
  }

  async function reply<T = string>(
    kind: Kind,
    path: string,
    args: Args = {},
    which = "",
  ) {
    const key = `${kind} ${path}${which && ` (${which})`}`;
    if (key in replies) throw new Error(`${key} was recorded twice`);
    const value = await call<T>(kind, path, args);
    replies[key] = JSON.parse(JSON.stringify(value ?? null));
    return value;
  }

  function signIn(client: object, key: string) {
    owner = key;
    send = readingClient(client, () => true);
  }

  function writes(object: unknown) {
    write.mockImplementationOnce(async ({ schema, targets }) => ({
      object: schema.parse(object) as never,
      modelId: targets[0].id,
    }));
  }

  return { t, net, replies, call, reply, signIn, writes, inPage };
}

export type SampleAccount = Awaited<ReturnType<typeof sampleAccount>>;
