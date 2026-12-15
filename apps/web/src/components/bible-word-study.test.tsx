// @vitest-environment happy-dom
import { getFunctionName } from "convex/server";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let BibleWordStudy: typeof import("./bible-word-study").BibleWordStudy;

const words = vi.hoisted(() => vi.fn());
const explain = vi.hoisted(() => vi.fn());
const cloudDefine = vi.hoisted(() => vi.fn());
const dictionaryFetch = vi.fn();
const dictionary = [
  '"Open English Wordnet 2026"',
  "comfort\t1\tn\t\t\tRelief from distress.\t",
  "bank\t3\tn\t\t\tA financial institution.\tmoney",
  "bank\t4\tn\t\t\tSloping ground by the water.\twater",
  "word\t2\tn\twɜːd\t\tA unit of language.\t",
  "",
].join("\n");
vi.mock("convex/react", () => ({
  useAction: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === "actions/bible:originalWords"
      ? words
      : getFunctionName(ref) === "actions/bible:defineEnglishWord"
        ? cloudDefine
        : explain,
}));
let root: Root;
const button = (text: string) =>
  Array.from(document.querySelectorAll("button")).find(
    (node) => node.textContent === text,
  );
beforeEach(async () => {
  vi.resetModules();
  ({ BibleWordStudy } = await import("./bible-word-study"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root")!);
  cloudDefine.mockReset().mockRejectedValue(new Error("Cloud source HTTP 403"));
  dictionaryFetch
    .mockReset()
    .mockImplementation(async () => new Response(dictionary));
  vi.stubGlobal("fetch", dictionaryFetch);
  words.mockReset().mockResolvedValue({
    reference: "John 1:1",
    originalId: "JHN.1.1",
    language: "Greek",
    edition: "Verified Greek edition",
    words: [
      {
        surface: "λογος",
        lemma: "",
        strongs: ["G3056"],
        morphology: ["N-NSM"],
      },
    ],
    entries: [
      {
        id: "G3056",
        lemma: "λόγος",
        transliteration: "logos",
        definition: "Source dictionary definition",
      },
    ],
    occurrences: [{ id: "G3056", references: ["JHN.1.2"] }],
    notices: ["Examples in this book, not an exhaustive concordance"],
    sources: [
      {
        title: "Source attribution",
        url: "https://example.com",
        license: "Public domain",
        revision: "fixture",
      },
    ],
  });
  explain.mockReset().mockResolvedValue({
    explanation: "An evidence-based explanation",
    reference: "John 1:1",
    wordIndex: 0,
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
describe("original-language word study in the reader", () => {
  it("does not call AI or sources until requested, then explains a verified original-word position", async () => {
    await act(async () =>
      root.render(<BibleWordStudy reference="John 1:1-5" />),
    );
    expect(words).not.toHaveBeenCalled();
    expect(explain).not.toHaveBeenCalled();
    await act(async () => button("Load original words")?.click());
    expect(words).toHaveBeenCalledWith({ reference: "John 1:1" });
    expect(document.body.textContent).not.toContain(
      "Source dictionary definition",
    );
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label^="Inspect original word"]',
        )
        ?.click(),
    );
    expect(document.body.textContent).toContain("G3056");
    expect(document.body.textContent).toContain("Source dictionary definition");
    expect(document.body.textContent).toContain("JHN.1.2");
    expect(explain).not.toHaveBeenCalled();
    await act(async () => button("Explain this original word")?.click());
    expect(explain).toHaveBeenCalledWith({
      reference: "John 1:1",
      wordIndex: 0,
    });
    expect(document.body.textContent).toContain(
      "An evidence-based explanation",
    );
  });
  it("uses the local sentence to rank English definitions without sharing the verse", async () => {
    const sentence = "He saw the bank and sat on the bank beside the water.";
    await act(async () =>
      root.render(
        <BibleWordStudy
          reference="Psalms 23:4"
          selectedText="bank"
          sentence={sentence}
          offset={sentence.lastIndexOf("bank")}
        />,
      ),
    );
    const line = document.querySelector("blockquote");
    expect(line?.textContent).toBe(sentence);
    expect(line?.querySelector("strong")?.previousSibling?.textContent).toBe(
      "He saw the bank and sat on the ",
    );
    expect(
      document.querySelector(
        '[aria-label="English dictionary"] p.definition-prose',
      )?.textContent,
    ).toContain("Sloping ground");
    expect(words).not.toHaveBeenCalled();
    expect(explain).not.toHaveBeenCalled();
    expect(cloudDefine).not.toHaveBeenCalled();
    expect(JSON.stringify(dictionaryFetch.mock.calls)).not.toContain("bank");
  });

  it("shows the selected English wording without inventing an original-word match", async () => {
    await act(async () =>
      root.render(<BibleWordStudy reference="John 1:1" selectedText="word" />),
    );
    expect(document.querySelector("details")?.open).toBe(false);
    expect(
      document.querySelector("[data-selected-english]")?.textContent,
    ).toContain("word");
    expect(dictionaryFetch).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\/dictionary\/english-2026\.tsv\.gz\?v=[0-9a-f]{12}$/u,
      ),
      expect.objectContaining({
        credentials: "omit",
        referrerPolicy: "no-referrer",
      }),
    );
    expect(cloudDefine).not.toHaveBeenCalled();
    expect(
      document.querySelector('[aria-label="English meaning"]')?.textContent,
    ).toContain("A unit of language.");
    expect(document.body.textContent).toContain("Open English Wordnet · 2026");
    expect(words).not.toHaveBeenCalled();
    await act(async () => button("Load original words")?.click());
    expect(document.querySelector('[aria-pressed="true"]')).toBeNull();
    expect(document.body.textContent).not.toContain(
      "Source dictionary definition",
    );
    expect(document.body.textContent).toContain("logos");
    expect(explain).not.toHaveBeenCalled();
  });
  it("retries a dictionary download without calling an account model", async () => {
    dictionaryFetch.mockResolvedValueOnce(new Response("", { status: 503 }));
    await act(async () =>
      root.render(<BibleWordStudy reference="John 1:1" selectedText="word" />),
    );
    expect(document.body.textContent).toContain(
      "Couldn’t open the English dictionary.",
    );
    await act(async () => button("Retry dictionary")?.click());
    expect(document.body.textContent).toContain("A unit of language.");
    expect(dictionaryFetch).toHaveBeenCalledTimes(2);
    expect(cloudDefine).not.toHaveBeenCalled();
  });
  it("fences a late English response when another word is selected", async () => {
    let resolveOld: (value: Response) => void = () => {};
    dictionaryFetch.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    await act(async () =>
      root.render(<BibleWordStudy reference="John 1:1" selectedText="word" />),
    );
    await act(async () =>
      root.render(
        <BibleWordStudy reference="John 1:1" selectedText="comfort" />,
      ),
    );
    await act(async () => resolveOld(new Response(dictionary)));
    expect(document.body.textContent).not.toContain("A unit of language.");
    expect(document.body.textContent).toContain("Relief from distress.");
    expect(
      document.querySelector("[data-selected-english]")?.textContent,
    ).toContain("comfort");
    expect(dictionaryFetch).toHaveBeenCalledOnce();
  });
});
