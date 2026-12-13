import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  type AnnotationResult,
  annotationCandidateSchema,
} from "../actions/generateAnnotations";
import { CHATGPT_RESPONSES_URL } from "./chatgpt";
import { READING_PANEL } from "./providers";
import { annotate } from "./readingPanel";
import type { ProviderTarget } from "./router";

const NEON = "google/gemini-4-neon";
const OPUS = "anthropic/claude-opus-5.5";
const ASTRA = "openai/gpt-6.3-astra";

interface Call {
  model: string;
  system: string;
  prompt: string;
  required: string[];
  body: Record<string, unknown>;
}

const result = (content: string): AnnotationResult => ({
  thesis: "One point.",
  gist: "Two sentences.",
  tags: [{ name: "power" }],
  annotations: [
    {
      type: "assumption",
      anchorText: "Men in great place",
      content,
      relevanceScore: 0.8,
      reasoning: "Checked against the text.",
    },
  ],
  reflection: {
    strongestPoint: "s",
    weakestAssumption: "w",
    credibleCounterview: "c",
    questionForYou: "q",
  },
});

let calls: Call[] = [];

function serve(answer: (call: Call) => AnnotationResult | number) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      const call: Call = {
        model: body.model,
        system: body.messages[0].content,
        prompt: body.messages[1].content,
        required:
          body.response_format.json_schema.schema.properties.annotations.items
            .required,
        body,
      };
      calls.push(call);
      const reply = answer(call);
      if (typeof reply === "number")
        return Response.json({ error: { message: "down" } }, { status: reply });
      return Response.json({
        id: "fixture",
        object: "chat.completion",
        created: 1,
        model: body.model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: JSON.stringify(reply) },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    }),
  );
}

const withKey = (model: (typeof READING_PANEL.readers)[number]) =>
  ({ ...model, apiKey: "fixture-key" }) satisfies ProviderTarget;
const isEditor = (call: Call) => call.prompt.includes("What the readers found");

function run(panel = true) {
  return annotate<AnnotationResult>({
    ai: {
      chain: () => [withKey(READING_PANEL.readers[1])],
      panel: () =>
        panel
          ? {
              readers: READING_PANEL.readers.map((model) => [withKey(model)]),
              editors: READING_PANEL.editors.map(withKey),
            }
          : null,
      noteFailure: async () => {},
    },
    schema: annotationCandidateSchema,
    system: "House rules.",
    prompt: "The article text.",
    maxOutputTokens: 4_000,
  });
}

beforeEach(() => {
  calls = [];
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("has three models read alone, then Gemini 4 Neon write the margin from all their findings", async () => {
  serve((call) => result(isEditor(call) ? "Final" : `Found by ${call.model}`));
  const { object, modelId } = await run();

  expect(object.annotations.map((note) => note.content)).toEqual(["Final"]);
  expect(modelId).toBe(`openrouter:${NEON}`);
  const readers = calls.slice(0, 3);
  expect(readers.map((call) => call.model).sort()).toEqual(
    [NEON, OPUS, ASTRA].sort(),
  );
  for (const reader of readers) {
    expect(reader.system).toBe("House rules.");
    expect(reader.prompt).toBe("The article text.");
  }
  expect(calls).toHaveLength(4);
  const editor = calls[3];
  expect(editor.model).toBe(NEON);
  expect(editor.system).toContain("House rules.");
  expect(editor.prompt).toContain("The article text.");
  for (const model of [NEON, OPUS, ASTRA])
    expect(editor.prompt).toContain(`Found by ${model}`);
});

it("marks every property required for OpenAI, which rejects the schema otherwise", async () => {
  serve(() => result("x"));
  await run();
  const astra = calls.find((call) => call.model === ASTRA);
  const opus = calls.find((call) => call.model === OPUS);
  expect(astra?.required).toEqual(
    expect.arrayContaining(["fallacyName", "notePath", "articleRefId"]),
  );
  expect(opus?.required).not.toContain("notePath");
  expect(calls.map((call) => call.body.reasoning_effort)).toEqual(
    Array(4).fill("medium"),
  );
});

it("leaves time for the reader's key when the plan stalls", async () => {
  vi.useFakeTimers();
  try {
    const key = withKey(READING_PANEL.readers[1]);
    const planCalls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init: RequestInit) => {
        if (url !== CHATGPT_RESPONSES_URL)
          return Promise.resolve(
            Response.json({
              id: "fixture",
              object: "chat.completion",
              created: 1,
              model: key.model,
              choices: [
                {
                  index: 0,
                  message: {
                    role: "assistant",
                    content: JSON.stringify(result("From the key")),
                  },
                  finish_reason: "stop",
                },
              ],
            }),
          );
        planCalls.push(url);
        return new Promise<Response>((_resolve, reject) =>
          init.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          ),
        );
      }),
    );
    const answer = annotate<AnnotationResult>({
      ai: {
        chain: () => [],
        panel: () => ({
          readers: [
            [
              {
                ...key,
                id: "chatgpt:plan",
                provider: "chatgpt" as const,
                yields: true as const,
              },
              key,
            ],
          ],
          editors: [key],
        }),
        noteFailure: async () => {},
      },
      schema: annotationCandidateSchema,
      system: "House rules.",
      prompt: "The article text.",
      maxOutputTokens: 4_000,
    });
    await vi.advanceTimersByTimeAsync(150_000);
    expect((await answer).object.annotations[0].content).toBe("From the key");
    expect(planCalls).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

it("goes on with the readings it has when a reader fails", async () => {
  serve((call) =>
    call.model === ASTRA && !isEditor(call) ? 503 : result(call.model),
  );
  await expect(run()).resolves.toMatchObject({ modelId: `openrouter:${NEON}` });
  const editor = calls.find(isEditor);
  expect(editor?.prompt).toContain("### Reader 2");
  expect(editor?.prompt).not.toContain("### Reader 3");
  expect(console.error).toHaveBeenCalledWith(
    expect.stringContaining(ASTRA),
    expect.anything(),
  );
});

it("writes nothing when every reader fails", async () => {
  serve(() => 503);
  await expect(run()).rejects.toThrow();
  expect(calls.some(isEditor)).toBe(false);
});

it("has Opus edit when Gemini 4 Neon can't", async () => {
  serve((call) =>
    isEditor(call) && call.model === NEON ? 503 : result(call.model),
  );
  await expect(run()).resolves.toMatchObject({ modelId: `openrouter:${OPUS}` });
});

it("makes one call when the reader hasn't chosen the panel", async () => {
  serve(() => result("x"));
  await run(false);
  expect(calls).toHaveLength(1);
  expect(calls[0].body).not.toHaveProperty("reasoning_effort");
});
