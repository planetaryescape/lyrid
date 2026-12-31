// @vitest-environment happy-dom
import { act, type PropsWithChildren, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AnnotationCard,
  type AnnotationCardData,
  type Reflection,
} from "./annotation-card";

const save = vi.hoisted(() => vi.fn());
const referenced = vi.hoisted(() => ({
  value: undefined as unknown,
  args: undefined as unknown,
}));
vi.mock("convex/react", () => ({
  useMutation: () => save,
  useQuery: (_ref: unknown, args: unknown) => {
    referenced.args = args;
    return referenced.value;
  },
}));
vi.mock("@lyrid/backend/convex/_generated/api", () => ({
  api: {
    annotations: { referencedArticle: "referencedArticle" },
    savedArticles: { save: "save" },
    userNotes: { getBody: "noteBody" },
  },
}));
vi.mock("framer-motion", () => ({
  motion: {
    div: ({
      children,
      initial: _i,
      animate: _a,
      transition: _t,
      ...props
    }: PropsWithChildren<Record<string, unknown>>) => (
      <div {...props}>{children}</div>
    ),
  },
}));

let root: Root;

function Card({
  annotation,
  reflections = [],
  kept = false,
  keeping = false,
  onKeep = () => {},
  onDismiss,
  onDiscuss,
  source,
  place,
  onStep,
}: {
  annotation: AnnotationCardData;
  reflections?: Reflection[];
  kept?: boolean;
  keeping?: boolean;
  onKeep?: () => void;
  onDismiss?: () => void;
  onDiscuss?: () => void;
  source?: { title: string; url?: string };
  place?: { index: number; total: number };
  onStep?: (delta: 1 | -1) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  return (
    <>
      <article ref={ref} />
      <AnnotationCard
        inline
        annotation={annotation}
        reflections={reflections}
        onReflect={async () => {}}
        onDeleteReflection={() => {}}
        kept={kept}
        keeping={keeping}
        onKeep={onKeep}
        onDismiss={onDismiss}
        onDiscuss={onDiscuss}
        source={source}
        place={place}
        onStep={onStep}
        paragraphIndex={2}
        containerRef={ref}
        layoutVersion={0}
        onClose={() => {}}
        onJump={() => {}}
      />
    </>
  );
}

const render = (annotation: Partial<AnnotationCardData>) =>
  act(async () =>
    root.render(
      <Card
        annotation={{
          _id: "a1",
          type: "assumption",
          anchorText: "anchor",
          content: "A short note.",
          ...annotation,
        }}
      />,
    ),
  );
const card = () => document.querySelector<HTMLElement>("[role='dialog']");
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === name);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  referenced.value = undefined;
  save.mockReset();
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root") as HTMLElement);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe("AnnotationCard kinds", () => {
  it("hydrates a deferred reflection only inside the opened card", async () => {
    referenced.value = {
      contentPlain: "The complete reflection, not its preview.",
    };
    await act(async () =>
      root.render(
        <Card
          annotation={{
            _id: "a1",
            type: "question",
            anchorText: "anchor",
            content: "Question?",
          }}
          reflections={[
            {
              _id: "note1",
              contentPlain: "preview",
              bodyDeferred: true,
              createdAt: 1,
            },
          ]}
        />,
      ),
    );
    expect(referenced.args).toEqual({ noteId: "note1" });
    expect(card()?.textContent).toContain(
      "The complete reflection, not its preview.",
    );
  });
  const kinds = [
    ["tension", "Tension", "pushback", "var(--kind-tension)"],
    ["fallacy", "Fallacy", "pushback", "var(--kind-fallacy)"],
    ["assumption", "Assumption", "pushback", "var(--kind-assumption)"],
    ["unsupported", "Unsupported", "pushback", "var(--kind-unsupported)"],
    [
      "other_explanation",
      "Other explanation",
      "pushback",
      "var(--kind-other-explanation)",
    ],
    ["strong_point", "Strong point", "support", "var(--kind-strong-point)"],
    ["crux", "Crux", "support", "var(--kind-crux)"],
    [
      "cross_reference",
      "Connection",
      "in your notes",
      "var(--kind-connection)",
    ],
    ["context", "Context", "connection", "var(--kind-context)"],
    ["question", "Question", "for you", "var(--kind-question)"],
  ] as const;

  it.each(kinds)(
    "titles %s with its family and colour",
    async (type, name, family, color) => {
      await render({ type });
      expect(card()?.textContent).toContain(`${name} · ${family}`);
      expect(card()?.style.getPropertyValue("--card-accent")).toBe(color);
      expect(card()?.getAttribute("aria-label")).toBe(`${name} annotation`);
    },
  );

  it("puts the fallacy's name in the title", async () => {
    await render({ type: "fallacy", fallacyName: "false dilemma" });
    expect(card()?.textContent).toContain("Fallacy · false dilemma · pushback");
  });

  it("asks pushback notes where the reader lands", async () => {
    await render({ type: "unsupported" });
    expect(card()?.querySelector("textarea")?.placeholder).toBe(
      "Where do you land on this?",
    );
  });

  it("draws a kind it doesn't know as a plain pencil note, without failing", async () => {
    await render({ type: "something_new" as never });
    expect(card()?.textContent).toContain("Note");
    expect(card()?.style.getPropertyValue("--card-accent")).toBe(
      "var(--pencil)",
    );
    expect(card()?.querySelector("textarea")?.placeholder).toBe(
      "Add your thoughts…",
    );
  });
});

describe("a connection to a library article", () => {
  const article = {
    _id: "art1",
    title: "The quiet cost of interruptions",
    estimatedReadMinutes: 7,
    read: false,
    saved: false,
  };

  it("shows the other article's title, minutes and read state, and Save for later", async () => {
    referenced.value = article;
    await render({ type: "cross_reference", articleRefId: "art1" });
    expect(referenced.args).toEqual({ annotationId: "a1" });
    expect(card()?.textContent).toContain("The quiet cost of interruptions");
    expect(card()?.textContent).toContain("7 min · unread");
    expect(card()?.textContent).toContain("in your library");
    expect(button("Save for later")).toBeDefined();
  });

  it("saves the article and never navigates", async () => {
    referenced.value = article;
    save.mockResolvedValue("id");
    const open = vi.fn();
    vi.stubGlobal("open", open);
    await render({ type: "cross_reference", articleRefId: "art1" });
    expect(card()?.querySelector("a[href]")).toBeNull();
    const before = window.location.href;
    await act(async () => button("Save for later")?.click());
    expect(save).toHaveBeenCalledWith({ articleId: "art1" });
    expect(open).not.toHaveBeenCalled();
    expect(window.location.href).toBe(before);
  });

  it("shows Saved, disabled, once the article is saved", async () => {
    referenced.value = { ...article, saved: true, read: true };
    await render({ type: "cross_reference", articleRefId: "art1" });
    expect(card()?.textContent).toContain("7 min · read");
    expect(button("Save for later")).toBeUndefined();
    expect((button("Saved") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => button("Saved")?.click());
    expect(save).not.toHaveBeenCalled();
  });

  it("says so in place when saving fails", async () => {
    referenced.value = article;
    save.mockRejectedValue(new Error("offline"));
    await render({ type: "cross_reference", articleRefId: "art1" });
    await act(async () => button("Save for later")?.click());
    expect(card()?.querySelector("[role='alert']")?.textContent).toBe(
      "Couldn't save that. Try again.",
    );
    expect((button("Save for later") as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("shows nothing for an article that is gone, and nothing for a vault note", async () => {
    referenced.value = null;
    await render({ type: "cross_reference", articleRefId: "art1" });
    expect(button("Save for later")).toBeUndefined();
    referenced.value = article;
    await render({
      type: "cross_reference",
      notePath: "Reading/attention.md",
      noteExcerpt: "From my vault.",
    });
    expect(button("Save for later")).toBeUndefined();
    expect(card()?.textContent).toContain("From my vault.");
  });
});

describe("keeping a margin note", () => {
  const note: AnnotationCardData = {
    _id: "a1",
    type: "fallacy",
    fallacyName: "straw man",
    anchorText: "anchor",
    content: "A short note.",
  };
  const keepButton = (name: string) => button(name) as HTMLButtonElement;

  it("offers Keep, and nothing more to press while it saves or once it is kept", async () => {
    const onKeep = vi.fn();
    await act(async () =>
      root.render(<Card annotation={note} onKeep={onKeep} />),
    );
    await act(async () => keepButton("Keep").click());
    expect(onKeep).toHaveBeenCalledTimes(1);
    await act(async () =>
      root.render(<Card annotation={note} keeping onKeep={onKeep} />),
    );
    expect(keepButton("Keep").disabled).toBe(true);
    await act(async () =>
      root.render(<Card annotation={note} kept onKeep={onKeep} />),
    );
    expect(keepButton("Kept").disabled).toBe(true);
    expect(keepButton("Kept").title).toBe("Kept in your notes");
  });
});

describe("copying a margin note", () => {
  const annotation: AnnotationCardData = {
    _id: "a1",
    type: "fallacy",
    anchorText: "the quoted passage",
    content: "What the note says.",
  };
  const copyButton = () =>
    document.querySelector<HTMLButtonElement>(
      "button[aria-label='Copy the passage and this note']",
    );
  const show = () =>
    act(async () =>
      root.render(
        <Card
          annotation={annotation}
          source={{ title: "An essay", url: "https://example.com/essay" }}
        />,
      ),
    );

  it("copies the passage, the note and a link to the article", async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await show();
    await act(async () => copyButton()?.click());
    expect(writeText).toHaveBeenCalledWith(
      "> the quoted passage\n\nWhat the note says.\n\n— [An essay](https://example.com/essay)",
    );
  });

  it("says so in place when the browser refuses the copy", async () => {
    const writeText = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("denied"))
      .mockResolvedValue();
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    await show();
    await act(async () => copyButton()?.click());
    expect(card()?.textContent).toContain("Couldn't copy this note.");
    await act(async () => button("Retry")?.click());
    expect(card()?.textContent).not.toContain("Couldn't copy this note.");
  });
});

describe("stepping to the next margin note", () => {
  const annotation: AnnotationCardData = {
    _id: "a1",
    type: "assumption",
    anchorText: "anchor",
    content: "A short note.",
  };
  const step = (name: string) =>
    document.querySelector<HTMLButtonElement>(`button[aria-label='${name}']`);
  const show = (place: { index: number; total: number }, onStep = vi.fn()) =>
    act(async () =>
      root.render(
        <Card annotation={annotation} place={place} onStep={onStep} />,
      ),
    );

  it("says which note this is and steps both ways", async () => {
    const onStep = vi.fn();
    await show({ index: 1, total: 3 }, onStep);
    expect(card()?.textContent).toContain("2 of 3");
    await act(async () => step("Next margin note")?.click());
    await act(async () => step("Previous margin note")?.click());
    expect(onStep.mock.calls).toEqual([[1], [-1]]);
  });

  it("steps with m and Shift+m from a control in the card, but not while typing or with single keys off", async () => {
    const onStep = vi.fn();
    await show({ index: 1, total: 3 }, onStep);
    const press = (target: Element | null, init: KeyboardEventInit) =>
      act(async () => {
        target?.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, ...init }),
        );
      });
    await press(step("Next margin note"), { key: "m" });
    await press(step("Next margin note"), { key: "M", shiftKey: true });
    await press(step("Next margin note"), { key: "m", metaKey: true });
    await press(card()?.querySelector("textarea") ?? null, { key: "m" });
    expect(card()?.querySelector("textarea")).not.toBeNull();
    expect(onStep.mock.calls).toEqual([[1], [-1]]);

    document.documentElement.dataset.keyboardShortcuts = "off";
    await press(step("Next margin note"), { key: "m" });
    delete document.documentElement.dataset.keyboardShortcuts;
    expect(onStep).toHaveBeenCalledTimes(2);
  });

  it("leaves m alone while a modal or a menu is open, or another handler took the key", async () => {
    const onStep = vi.fn();
    await show({ index: 1, total: 3 }, onStep);
    const press = (init: KeyboardEventInit, taken = false) =>
      act(async () => {
        const event = new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          ...init,
        });
        if (taken) event.preventDefault();
        step("Next margin note")?.dispatchEvent(event);
      });
    for (const overlay of [
      { name: "aria-modal", value: "true" },
      { name: "data-radix-popper-content-wrapper", value: "" },
    ]) {
      const open = document.createElement("div");
      open.setAttribute(overlay.name, overlay.value);
      document.body.append(open);
      await press({ key: "m" });
      open.remove();
    }
    await press({ key: "m" }, true);
    await press({ key: "m", isComposing: true });
    expect(onStep).not.toHaveBeenCalled();

    await press({ key: "m" });
    expect(onStep.mock.calls).toEqual([[1]]);
  });

  it("stops at the first and the last note", async () => {
    await show({ index: 0, total: 2 });
    expect(step("Previous margin note")?.disabled).toBe(true);
    expect(step("Next margin note")?.disabled).toBe(false);
    await show({ index: 1, total: 2 });
    expect(step("Next margin note")?.disabled).toBe(true);
  });

  it("shows no steps for the only note of a text", async () => {
    await show({ index: 0, total: 1 });
    expect(step("Next margin note")).toBeNull();
  });

  it("hides a margin note when onDismiss is provided", async () => {
    const onDismiss = vi.fn();
    await act(async () =>
      root.render(
        <Card
          annotation={{
            _id: "a1",
            type: "question",
            anchorText: "anchor",
            content: "A shared question.",
            isShared: true,
          }}
          onDismiss={onDismiss}
        />,
      ),
    );
    expect(card()?.textContent).not.toContain("for you");
    const hide = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Hide this note"]',
    );
    expect(hide).not.toBeNull();
    await act(async () => hide?.click());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("opens a discussion thread when onDiscuss is provided", async () => {
    const onDiscuss = vi.fn();
    await act(async () =>
      root.render(
        <Card
          annotation={{
            _id: "a1",
            type: "assumption",
            anchorText: "anchor",
            content: "A debatable premise.",
            isShared: true,
          }}
          onDiscuss={onDiscuss}
        />,
      ),
    );
    const discuss = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Discuss this note"]',
    );
    expect(discuss).not.toBeNull();
    await act(async () => discuss?.click());
    expect(onDiscuss).toHaveBeenCalledTimes(1);
  });
});
