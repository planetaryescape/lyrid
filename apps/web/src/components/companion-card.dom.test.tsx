// @vitest-environment happy-dom
import { act, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CompanionThread } from "@/lib/companion";
import { CompanionCard } from "./companion-card";

const capabilities = vi.hoisted(() => ({ text: true }));
vi.mock("convex/react", async (original) => ({
  ...(await original<typeof import("convex/react")>()),
  useQuery: () => capabilities,
}));

let root: Root;
let host: HTMLDivElement;
const callbacks = {
  onClose: vi.fn(),
  onDelete: vi.fn(),
  onFollowUp: vi.fn(),
  onRegenerate: vi.fn(),
  onJump: vi.fn(),
  onKeep: vi.fn(),
  onResync: vi.fn(),
};

function Fixture({
  mode,
  wide,
  marginMode = "sidenotes",
  data,
}: {
  mode: CompanionThread["mode"];
  data?: Partial<CompanionThread>;
  wide?: boolean;
  marginMode?: "sidenotes" | "phone" | "sheet";
}) {
  const containerRef = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(mode === "article");
  const isWide = wide ?? expanded;
  const thread: CompanionThread = {
    id: "thread-1",
    mode,
    selection: "",
    paragraphIndex: null,
    turns: [{ role: "assistant", content: "The answer appears exactly once." }],
    status: "done",
    ...data,
  };
  return (
    <div data-margin-mode={marginMode}>
      <CompanionCard
        thread={thread}
        inline
        containerRef={containerRef}
        layoutVersion={0}
        range={null}
        {...callbacks}
        wide={isWide}
        onExpand={() => setExpanded(true)}
        readerTypography={{
          "--reader-pane-size": "24px",
          "--reader-leading": "1.8",
          fontFamily: "Georgia",
        }}
      />
    </div>
  );
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  Object.values(callbacks).forEach((callback) => {
    callback.mockReset();
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete document.documentElement.dataset.readerPane;
  vi.unstubAllGlobals();
});

describe("definitions beside the passage", () => {
  it.each(["She played the bass.", "The bass."])(
    "only previews alternate pronunciations when the clues tie in %s",
    async (usage) => {
      const file = [
        '"Open English Wordnet 2026"',
        "bass\t1\tn\tbeɪs\t\tThe lowest part of the musical range.\tplayed",
        "bass\t2\tn\tbæs\t\tA type of fish.",
        "bass\t3\tn\tbeɪs\t\tA low singing voice.",
        "",
      ].join("\n");
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(file)),
      );
      await act(async () =>
        root.render(
          <Fixture
            mode="define"
            wide
            data={{
              selection: "bass",
              usage,
              status: "error",
              error: "No model",
              errorCode: "no_provider",
              turns: [{ role: "assistant", content: "" }],
            }}
          />,
        ),
      );
      expect(document.body.textContent).toContain(usage);
      expect(
        document
          .querySelector("details")
          ?.textContent?.includes("A type of fish."),
      ).toBe(usage.includes("played"));
      expect(document.body.textContent).toContain("beɪs");
      expect(document.body.textContent).toContain("bæs");
      expect(document.querySelector("details")?.textContent).toContain(
        "A low singing voice.",
      );
      expect(
        document.querySelector('a[href="/account/services#ai-providers"]'),
      ).not.toBeNull();
      expect(document.body.textContent).not.toContain("Retry");
      expect(document.body.textContent).not.toContain("No model");
      expect(
        document.querySelector(
          "button[title='Keep this answer in your notes']",
        ),
      ).toBeNull();
      expect(callbacks.onKeep).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    "keeps the occurrence and reader typography with wide=%s",
    async (wide) => {
      const usage =
        "I caught the bass while you played the bass near the pier.";
      act(() =>
        root.render(
          <Fixture
            mode="define"
            wide={wide}
            data={{
              selection: "bass",
              usage,
              usageOffset: usage.lastIndexOf("bass"),
            }}
          />,
        ),
      );
      const quote = document.querySelector("blockquote");
      expect(quote?.querySelector("strong")?.previousSibling?.textContent).toBe(
        "I caught the bass while you played the ",
      );
      const card = quote?.parentElement;
      expect(card?.style.getPropertyValue("--reader-font")).toBe("Georgia");
      expect(card?.style.getPropertyValue("--reader-size")).toBe("24px");
      expect(card?.style.getPropertyValue("--reader-leading")).toBe("1.8");
      const answer = [...(card?.querySelectorAll("p") ?? [])].find(
        (node) => node.textContent === "The answer appears exactly once.",
      );
      expect(answer?.className).toContain("var(--reader-size");
    },
  );

  it("leaves a partial answer alone if the model stops", async () => {
    const download = vi.fn();
    vi.stubGlobal("fetch", download);
    act(() =>
      root.render(
        <Fixture
          mode="define"
          wide
          data={{
            selection: "bass",
            status: "error",
            error: "Interrupted",
          }}
        />,
      ),
    );
    expect(download).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      "The answer appears exactly once.",
    );
  });
});

it("offers a service when a reader without one asks a question", () => {
  const failed = (
    <Fixture
      mode="ask"
      data={{ status: "error", error: "Check your account." }}
    />
  );
  capabilities.text = false;
  try {
    act(() => root.render(failed));
    expect(
      host.querySelector('a[href="/account/services#ai-providers"]')
        ?.textContent,
    ).toBe("Connect a service");
    expect(host.textContent).not.toContain("Check your account.");
  } finally {
    capabilities.text = true;
  }
});

describe("CompanionCard reader pane", () => {
  it("expands a passage answer beside the passage without duplicating its body", () => {
    act(() => root.render(<Fixture mode="ask" />));
    const expand = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Read answer beside passage"]',
    );
    expect(expand).not.toBeNull();
    act(() => expand?.click());
    expect(
      document.body.querySelector('dialog[aria-label="Ask passage"]'),
    ).not.toBeNull();
    expect(
      document.body.textContent?.match(/The answer appears exactly once\./g),
    ).toHaveLength(1);
  });

  it("opens whole-article answers in the wide pane automatically", () => {
    act(() => root.render(<Fixture mode="article" />));
    expect(
      document.body.querySelector('dialog[aria-label="Ask the article"]'),
    ).not.toBeNull();
    expect(
      document.body.textContent?.match(/The answer appears exactly once\./g),
    ).toHaveLength(1);
    expect(
      document
        .querySelector("dialog")
        ?.style.getPropertyValue("--reader-pane-size"),
    ).toBe("24px");
    expect(
      document
        .querySelector("dialog")
        ?.style.getPropertyValue("--reader-leading"),
    ).toBe("1.8");
  });

  it("keeps one root-owned expanded answer and its follow-up draft across margin mode changes", () => {
    act(() => root.render(<Fixture mode="ask" wide />));
    const draft = document.querySelector<HTMLInputElement>(
      'input[aria-label="Ask a follow-up"]',
    )!;
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )?.set;
      setter?.call(draft, "keep this question");
      draft.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => root.render(<Fixture mode="ask" wide marginMode="phone" />));
    expect(document.querySelectorAll("dialog")).toHaveLength(1);
    expect(
      document.body.textContent?.match(/The answer appears exactly once\./g),
    ).toHaveLength(1);
    expect(
      document.querySelector<HTMLInputElement>(
        'input[aria-label="Ask a follow-up"]',
      )?.value,
    ).toBe("keep this question");
  });
});
