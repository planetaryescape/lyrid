// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import type { CompanionThread } from "./companion";
import { answerOnDevice, definitionQuotation } from "./device-companion";
import { definitionClueQuestion } from "./lookups";
import { answerWithDownload } from "./offline-answers";

vi.mock("./offline-answers", () => ({ answerWithDownload: vi.fn() }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function context() {
  const sentence = "He caught a bass while she played the bass.";
  const container = document.createElement("div");
  container.innerHTML =
    '<div data-article-body><p data-para="1">' +
    sentence +
    '</p><p data-para="2">They took the noon ferry.</p></div>';
  const thread: CompanionThread = {
    id: "local",
    status: "streaming",
    selection: "bass",
    mode: "define",
    usageOffset: sentence.lastIndexOf("bass"),
    paragraphIndex: 0,
    turns: [],
  };
  return {
    title: "On the shore",
    container,
    thread,
    sentence,
    history: [],
    settings: { answerLevel: "plain", answerLength: "brief" } as const,
    signal: new AbortController().signal,
  };
}

it("separates two uses of the same word in one sentence", () => {
  const { sentence } = context();
  const fish = definitionQuotation(sentence, "bass", sentence.indexOf("bass"));
  const instrument = definitionQuotation(
    sentence,
    "bass",
    sentence.lastIndexOf("bass"),
  );
  expect(fish).toContain("caught a ⟦bass⟧");
  expect(fish).not.toContain("played");
  expect(instrument).toContain("played the ⟦bass⟧");
  expect(instrument).not.toContain("caught");
});

it("preserves case, punctuation and other words when marking a term", () => {
  expect(definitionQuotation("Lead the team.", "lead", 0)).toBe(
    "⟦Lead⟧ the team.",
  );
  expect(definitionQuotation("A bassoon and a bass.", "bass", 16)).toBe(
    "A bassoon and a ⟦bass⟧.",
  );
  expect(definitionQuotation("A price of $3.50.", "$3.50", 11)).toBe(
    "A price of ⟦$3.50⟧.",
  );
  expect(definitionQuotation("Keep reading.", "reading", 2)).toBe(
    "Keep reading.",
  );
});

it("uses the downloaded reader before a built-in model and preserves the clue on follow-up", async () => {
  const availability = vi.fn();
  vi.stubGlobal("LanguageModel", { availability });
  const local = vi.mocked(answerWithDownload);
  local
    .mockResolvedValueOnce("A bass is a musical instrument.")
    .mockResolvedValueOnce('The clue is "played the ⟦bass⟧".');
  const input = context();
  const meaning = await answerOnDevice(input);
  expect(meaning).toBe("A bass is a musical instrument.");
  const result = await answerOnDevice({
    ...input,
    history: [
      { role: "assistant", content: meaning ?? "" },
      { role: "user", content: "Which word gives that away?" },
    ],
  });
  expect(result).toBe('The clue is "played the bass".');
  expect(availability).not.toHaveBeenCalled();
  const [definition, follow] = local.mock.calls.map(
    ([question]) => question.input,
  );
  expect(definition).toContain("played the ⟦bass⟧");
  expect(follow).toContain("played the ⟦bass⟧");
  expect(follow).toContain("Which word gives that away?");
  expect(follow).toContain("A bass is a musical instrument.");
  expect(follow).not.toContain("caught");
});

it.each([
  ["caught", "played", "A bass is a fish.", 0],
  ["played", "caught", "A bass is a musical instrument.", 1],
] as const)(
  "finds the clue “%s” beside the selected use",
  async (clue, other, meaning, which) => {
    const input = context();
    input.thread.usageOffset = which
      ? input.sentence.lastIndexOf("bass")
      : input.sentence.indexOf("bass");
    const reply = `The word “${clue}” is the clue.`;
    const local = vi.mocked(answerWithDownload).mockResolvedValueOnce(reply);
    expect(
      await answerOnDevice({
        ...input,
        history: [
          { role: "assistant", content: meaning },
          { role: "user", content: definitionClueQuestion },
        ],
      }),
    ).toBe(reply);
    const prompt = local.mock.calls[0][0].input;
    expect(prompt).toContain(meaning);
    expect(prompt).toContain(`“${clue}”`);
    expect(prompt).not.toContain(other);
    expect(prompt).not.toContain("“bass”");
  },
);

it.each(['"light"', "“weight”", "“bag was enough”"])(
  "rejects %s as evidence when it isn't a nearby word",
  async (quote) => {
    const input = context();
    const sentence = "The bag was light enough to lift.";
    vi.mocked(answerWithDownload).mockResolvedValueOnce(
      `The word ${quote} explains it.`,
    );
    expect(
      await answerOnDevice({
        ...input,
        sentence,
        thread: {
          ...input.thread,
          selection: "light",
          usageOffset: sentence.indexOf("light"),
        },
        history: [
          { role: "assistant", content: "Light means easy to carry." },
          { role: "user", content: definitionClueQuestion },
        ],
      }),
    ).toBe("I couldn’t find a clear clue in this sentence.");
  },
);

it("asks from the open article and keeps the reader’s chosen length and level", async () => {
  const local = vi.mocked(answerWithDownload).mockResolvedValueOnce("Noon. ¶2");
  const input = context();
  const answer = await answerOnDevice({
    ...input,
    sentence: undefined,
    thread: {
      ...input.thread,
      mode: "article",
      selection: "",
      paragraphIndex: null,
      question: "When is the ferry?",
    },
  });
  expect(answer).toEqual("Noon. ¶2");
  const prompt = local.mock.calls[0][0];
  expect(prompt.instructions).toContain("two sentences");
  expect(prompt.instructions).toContain("simple words");
  expect(JSON.parse(prompt.input)).toMatchObject({
    question: "When is the ferry?",
    excerpts: expect.arrayContaining([
      { paragraph: 2, text: "They took the noon ferry." },
    ]),
  });
});

it("uses an already available browser model if the download cannot run", async () => {
  vi.mocked(answerWithDownload).mockRejectedValueOnce(new Error("runtime"));
  const destroy = vi.fn();
  vi.stubGlobal("LanguageModel", {
    availability: async () => "available",
    create: async () => ({
      prompt: async () => "⟦Bass⟧ is the instrument.",
      destroy,
    }),
  });
  expect(await answerOnDevice(context())).toBe("Bass is the instrument.");
  expect(destroy).toHaveBeenCalledOnce();
});

it("asks the browser to use the same nearby words when the download cannot run", async () => {
  vi.mocked(answerWithDownload).mockResolvedValueOnce(null);
  const prompt = vi.fn(
    async (_text: string) => 'The word "caught" means this is a fish.',
  );
  vi.stubGlobal("LanguageModel", {
    availability: async () => "available",
    create: async () => ({ prompt, destroy: vi.fn() }),
  });
  const result = await answerOnDevice({
    ...context(),
    history: [
      { role: "assistant", content: "Bass is a musical instrument." },
      { role: "user", content: definitionClueQuestion },
    ],
  });
  expect(prompt.mock.calls[0][0]).toContain("“played”");
  expect(prompt.mock.calls[0][0]).not.toContain("“caught”");
  expect(result).toBe("I couldn’t find a clear clue in this sentence.");
});

it("stops before trying another model when cancelled", async () => {
  const controller = new AbortController();
  const availability = vi.fn();
  vi.stubGlobal("LanguageModel", { availability });
  vi.mocked(answerWithDownload).mockImplementationOnce(async () => {
    controller.abort();
    return "Too late.";
  });
  await expect(
    answerOnDevice({ ...context(), signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(availability).not.toHaveBeenCalled();
});

it("passes expectedInputs/expectedOutputs and respects inputQuota via measureInputUsage", async () => {
  vi.mocked(answerWithDownload).mockResolvedValue(null);
  const expected = {
    expectedInputs: [{ type: "text", languages: ["en"] }],
    expectedOutputs: [{ type: "text", languages: ["en"] }],
  };
  const availability = vi.fn(async () => "available");
  const prompt = vi.fn(async () => "Should not run");
  const destroy = vi.fn();
  const measureInputUsage = vi.fn(async () => 4000);
  const create = vi.fn(async () => ({
    prompt,
    destroy,
    measureInputUsage,
    inputUsage: 200,
    inputQuota: 4096,
  }));
  vi.stubGlobal("LanguageModel", { availability, create });

  expect(await answerOnDevice(context())).toBeNull();
  expect(availability).toHaveBeenCalledWith(expected);
  expect(create).toHaveBeenCalledWith(expect.objectContaining(expected));
  expect(measureInputUsage).toHaveBeenCalledOnce();
  expect(prompt).not.toHaveBeenCalled();
  expect(destroy).toHaveBeenCalledOnce();
});
