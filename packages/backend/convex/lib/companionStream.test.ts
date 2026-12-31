import { afterEach, describe, expect, it, vi } from "vitest";
import {
  completeJson,
  REASONING_HEADROOM_TOKENS,
  streamChat,
} from "./companionStream";

function sse(lines: string[]) {
  return new Response(lines.map((l) => `data: ${l}\n\n`).join(""), {
    headers: { "Content-Type": "text/event-stream" },
  });
}

async function collect(
  provider: "openrouter" | "anthropic" | "openai" | "chatgpt",
) {
  const out = [];
  for await (const e of streamChat({
    target: { provider, model: "m", apiKey: "k" },
    messages: [{ role: "user", content: "hi" }],
    web: false,
    maxTokens: 10,
  }))
    out.push(e);
  return out;
}

describe("streamChat output cap", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ["openrouter", "max_tokens", 10 + REASONING_HEADROOM_TOKENS],
    ["openai", "max_completion_tokens", 10 + REASONING_HEADROOM_TOKENS],
    ["anthropic", "max_tokens", 10],
  ] as const)(
    "gives %s reasoning room on top of the answer's budget",
    async (provider, field, expected) => {
      let sent: Record<string, unknown> = {};
      vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
        sent = JSON.parse(String(init.body));
        return sse(["[DONE]"]);
      });
      for await (const _ of streamChat({
        target: { provider, model: "m", apiKey: "k" },
        messages: [{ role: "user", content: "hi" }],
        web: false,
        maxTokens: 10,
      }));
      expect(sent[field]).toBe(expected);
    },
  );

  it.each([
    ["anthropic", { stop_reason: "refusal", content: [] }],
    [
      "openai",
      {
        choices: [
          { finish_reason: "stop", message: { content: null, refusal: "No" } },
        ],
      },
    ],
    [
      "openrouter",
      {
        choices: [
          { finish_reason: "content_filter", message: { content: "partial" } },
        ],
      },
    ],
  ] as const)(
    "propagates %s refusals from library searches",
    async (provider, body) => {
      vi.stubGlobal("fetch", async () => Response.json(body));
      await expect(
        completeJson({
          target: { provider, model: "m", apiKey: "k" },
          messages: [{ role: "user", content: "find a passage" }],
          jsonSchema: {},
          maxTokens: 10,
        }),
      ).rejects.toThrow("safety");
    },
  );

  it("reports a chat-completions stream that stopped at the length limit", async () => {
    vi.stubGlobal("fetch", async () =>
      sse([
        '{"choices":[{"delta":{"content":"[A](/read/jd7"}}]}',
        '{"choices":[{"delta":{},"finish_reason":"length"}]}',
        "[DONE]",
      ]),
    );
    expect(await collect("openrouter")).toEqual([
      { type: "text", text: "[A](/read/jd7" },
      { type: "truncated" },
    ]);
  });

  it("reports an Anthropic stream that stopped at max_tokens", async () => {
    vi.stubGlobal("fetch", async () =>
      sse([
        '{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}',
        '{"type":"message_delta","delta":{"stop_reason":"max_tokens"}}',
        '{"type":"message_stop"}',
      ]),
    );
    expect(await collect("anthropic")).toEqual([
      { type: "text", text: "Hi" },
      { type: "truncated" },
    ]);
  });

  it.each([
    [
      "openrouter",
      '{"choices":[{"finish_reason":"content_filter","delta":{"content":"hidden"}}]}',
    ],
    ["openai", '{"choices":[{"delta":{"refusal":"withheld"}}]}'],
    ["anthropic", '{"type":"message_delta","delta":{"stop_reason":"refusal"}}'],
    ["chatgpt", '{"type":"response.refusal.delta","delta":"withheld"}'],
    [
      "chatgpt",
      '{"type":"response.output_item.done","item":{"content":[{"type":"refusal"}]}}',
    ],
    [
      "chatgpt",
      '{"type":"response.content_part.added","part":{"type":"refusal"}}',
    ],
    [
      "chatgpt",
      '{"type":"response.completed","response":{"output":[{"content":[{"type":"refusal"}]}]}}',
    ],
    [
      "chatgpt",
      '{"type":"response.incomplete","response":{"incomplete_details":{"reason":"content_filter"}}}',
    ],
  ] as const)("stops on a safety response from %s", async (provider, event) => {
    vi.stubGlobal("fetch", async () => sse([event]));
    expect(await collect(provider)).toEqual([
      {
        type: "error",
        error: expect.objectContaining({
          message: expect.stringContaining("safety"),
        }),
      },
    ]);
  });

  it("does not include flagged input in a moderation error", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json(
        {
          error: {
            code: 403,
            metadata: { reasons: ["abuse"], flagged_input: "private passage" },
          },
        },
        { status: 403 },
      ),
    );
    const [event] = await collect("openrouter");
    expect(event?.type).toBe("error");
    if (event?.type !== "error") return;
    expect(String(event.error)).toContain("safety");
    expect(String(event.error)).not.toContain("private passage");
  });

  it("says nothing extra when the model finished", async () => {
    vi.stubGlobal("fetch", async () =>
      sse([
        '{"choices":[{"delta":{"content":"Done"},"finish_reason":"stop"}]}',
        "[DONE]",
      ]),
    );
    expect(await collect("openrouter")).toEqual([
      { type: "text", text: "Done" },
    ]);
  });
});
