// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UpNextShelf } from "./up-next-shelf";

const state = vi.hoisted(() => ({
  overview: undefined as unknown,
  status: "Exhausted" as string,
  loadMore: vi.fn(),
  saved: [] as unknown[],
  membershipReady: true,
  queryCalls: [] as string[],
  calls: [] as { name: string; args: unknown }[],
  fail: false,
  changed: true,
  toast: vi.fn(),
  toastError: vi.fn(),
  enqueue: vi.fn(async (_payload: Record<string, unknown>) => {}),
}));

vi.mock("convex/react", async () => {
  const { getFunctionName } =
    await vi.importActual<typeof import("convex/server")>("convex/server");
  return {
    useQuery: (fn: unknown, args: { articleId: string }) => {
      const name = getFunctionName(fn as never);
      state.queryCalls.push(name);
      return name === "savedArticles:isSaved"
        ? state.membershipReady
          ? state.saved.includes(args.articleId)
          : undefined
        : state.overview;
    },
    usePaginatedQuery: () => ({
      results:
        (state.overview as { upNext: unknown[] } | undefined)?.upNext ?? [],
      status: state.status,
      loadMore: state.loadMore,
    }),
    useMutation: (fn: unknown) => async (args: unknown) => {
      state.calls.push({ name: getFunctionName(fn as never), args });
      if (state.fail) throw new Error("no");
      if (getFunctionName(fn as never) === "articles:archive")
        return { changed: state.changed, finishedAt: 17 };
    },
  };
});
vi.mock("@/lib/offline/context", () => ({
  useOffline: () => ({
    status: { isOfflineMode: false },
    articles: [],
    outbox: [],
    enqueueMutation: state.enqueue,
  }),
}));
vi.mock("sonner", () => ({
  toast: Object.assign((...a: unknown[]) => state.toast(...a), {
    error: (...a: unknown[]) => state.toastError(...a),
  }),
}));
vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("framer-motion", () => ({
  useReducedMotion: () => false,
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
  motion: {
    li: ({
      children,
      className,
      ...rest
    }: {
      children: React.ReactNode;
      className?: string;
      "data-nav-row"?: boolean;
    }) => (
      <li className={className} data-nav-row={rest["data-nav-row"]}>
        {children}
      </li>
    ),
  },
}));

let root: Root;
beforeEach(() => {
  state.overview = {
    upNext: [
      { _id: "a", title: "First piece", source: "example.org", minutes: 9 },
      {
        _id: "b",
        title: "Second piece",
        source: undefined,
        minutes: undefined,
      },
    ],
  };
  state.saved = [];
  state.membershipReady = true;
  state.queryCalls = [];
  state.status = "Exhausted";
  state.loadMore = vi.fn();
  state.calls = [];
  state.fail = false;
  state.changed = true;
  state.toast = vi.fn();
  state.toastError = vi.fn();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});
const render = () => act(async () => root.render(<UpNextShelf />));

describe("Up next shelf", () => {
  it("queries each visible membership instead of a truncated global list, and waits for readiness", async () => {
    state.saved = ["b"];
    await render();
    expect(state.queryCalls).toEqual([
      "savedArticles:isSaved",
      "savedArticles:isSaved",
    ]);
    const buttons = document.querySelectorAll<HTMLButtonElement>(
      '[data-nav-action="save"]',
    );
    expect(buttons[0].getAttribute("aria-pressed")).toBe("false");
    expect(buttons[1].getAttribute("aria-pressed")).toBe("true");
    state.membershipReady = false;
    await render();
    expect(buttons[0].disabled).toBe(true);
    expect(buttons[0].hasAttribute("aria-pressed")).toBe(false);
    await act(async () => buttons[0].click());
    expect(state.calls).toEqual([]);
  });
  it("observes the persistent desk viewport with 600px of load-ahead", async () => {
    let options: IntersectionObserverInit | undefined;
    const observe = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(
          _callback: IntersectionObserverCallback,
          init?: IntersectionObserverInit,
        ) {
          options = init;
        }
        observe = observe;
        disconnect() {}
      },
    );
    state.status = "CanLoadMore";
    try {
      await act(async () =>
        root.render(
          <div className="desk-route">
            <UpNextShelf />
          </div>,
        ),
      );
      expect(options).toEqual({
        root: document.querySelector(".desk-route"),
        rootMargin: "0px 0px 600px 0px",
      });
      expect(observe).toHaveBeenCalledWith(
        document.querySelector("button[data-nav-item]")?.parentElement,
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
  it("lists unread articles with a source and minutes line", async () => {
    await render();
    const rows = document.querySelectorAll("li");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("First piece");
    expect(rows[0].textContent).toContain("example.org · 9 min");
    expect(rows[0].querySelector("a")?.getAttribute("href")).toBe("/read/a");
  });

  it("says Reading after an article's source and minutes once it is opened", async () => {
    state.overview = {
      upNext: [
        {
          _id: "a",
          title: "Opened piece",
          source: "example.org",
          minutes: 9,
          reading: true,
        },
        {
          _id: "b",
          title: "Fresh piece",
          source: "example.org",
          minutes: 4,
          reading: false,
        },
      ],
    };
    await render();
    const rows = document.querySelectorAll("li");
    expect(rows[0].textContent).toContain("example.org · 9 min · Reading");
    expect(rows[1].textContent).not.toContain("Reading");
  });

  it("does not offer Undo for an archive made elsewhere", async () => {
    state.changed = false;
    await render();
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Archive First piece"]',
        )
        ?.click(),
    );
    expect(state.calls).toHaveLength(1);
    expect(state.toast).not.toHaveBeenCalled();
  });

  it("archives with an Undo that restores", async () => {
    await render();
    const archive = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Archive First piece"]',
    );
    expect(archive).not.toBeNull();
    await act(async () => archive?.click());
    expect(state.calls).toEqual([
      { name: "articles:archive", args: { articleId: "a" } },
    ]);
    const [message, options] = state.toast.mock.calls[0];
    expect(message).toBe("Archived “First piece”");
    expect(options.action.label).toBe("Undo");
    await act(async () => options.action.onClick());
    expect(state.calls[1]).toEqual({
      name: "articles:restore",
      args: { articleId: "a", expectedFinishedAt: 17 },
    });
  });

  it("a failed Undo says so on the shelf with Retry, not in a toast", async () => {
    await render();
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Archive First piece"]',
        )
        ?.click(),
    );
    const [, options] = state.toast.mock.calls[0];
    state.fail = true;
    await act(async () => options.action.onClick());
    expect(state.toastError).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't restore it. Find it in search instead.",
    );
    state.fail = false;
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('[role="alert"] button')
        ?.click(),
    );
    expect(state.calls.at(-1)).toEqual({
      name: "articles:restore",
      args: { articleId: "a", expectedFinishedAt: 17 },
    });
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("keeps the row and shows the failure on the shelf with Retry", async () => {
    state.fail = true;
    await render();
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Archive First piece"]',
        )
        ?.click(),
    );
    expect(state.toastError).not.toHaveBeenCalled();
    expect(state.toast).not.toHaveBeenCalled();
    const alert = document.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Couldn't archive “First piece”");
    expect(document.querySelectorAll("li")).toHaveLength(2);
    state.fail = false;
    await act(async () =>
      alert?.querySelector<HTMLButtonElement>("button")?.click(),
    );
    expect(state.calls.at(-1)).toEqual({
      name: "articles:archive",
      args: { articleId: "a" },
    });
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("offers More while pages remain, and loads the next one", async () => {
    state.status = "CanLoadMore";
    await render();
    const more = Array.from(document.querySelectorAll("button")).find(
      (b) => b.textContent === "More",
    );
    expect(more).toBeDefined();
    await act(async () => more?.click());
    expect(state.loadMore).toHaveBeenCalledWith(8);
  });

  it("keeps paging past an empty page", async () => {
    state.overview = { upNext: [] };
    state.status = "CanLoadMore";
    await render();
    const more = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "More",
    );
    await act(async () => more?.click());
    expect(state.loadMore).toHaveBeenCalledWith(8);
  });

  it("has no More once every article is listed", async () => {
    await render();
    expect(document.body.textContent).not.toContain("More");
  });

  it("offers a menu per row where there is no margin", async () => {
    await render();
    const triggers = document.querySelectorAll(
      'button[aria-label^="Actions for "]',
    );
    expect(triggers).toHaveLength(2);
  });

  it("is reachable by keyboard, revealed on row hover and focus", async () => {
    await render();
    const archive = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Archive First piece"]',
    );
    expect(archive?.tabIndex).toBe(0);
    // Hidden only where a pointer can hover; revealed on row hover and focus
    expect(archive?.className).toContain("[@media(hover:hover)]:opacity-0");
    expect(archive?.className).toContain(
      "[@media(hover:hover)]:focus-visible:opacity-100",
    );
    expect(archive?.className).toContain("group-focus-within/row");
  });

  it("renders nothing while loading or when nothing is waiting", async () => {
    state.overview = undefined;
    await render();
    expect(document.querySelector("section")).toBeNull();
    state.overview = { upNext: [] };
    await render();
    expect(document.querySelector("section")).toBeNull();
  });

  describe("keyboard", () => {
    const press = (key: string, target: Element = document.body) =>
      act(async () => {
        target.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    const links = () =>
      Array.from(document.querySelectorAll<HTMLElement>("[data-nav-item]"));

    it("j and k move focus between rows, and the arrows once a row has it", async () => {
      await render();
      await press("ArrowDown");
      expect(document.activeElement).not.toBe(links()[0]);
      await press("j");
      expect(document.activeElement).toBe(links()[0]);
      await press("j");
      expect(document.activeElement).toBe(links()[1]);
      await press("ArrowUp");
      expect(document.activeElement).toBe(links()[0]);
      await press("k");
      expect(document.activeElement).toBe(links()[0]);
    });

    it("x archives the focused row, moves focus on, and u undoes it", async () => {
      await render();
      await press("j");
      await press("x");
      expect(state.calls).toEqual([
        { name: "articles:archive", args: { articleId: "a" } },
      ]);
      expect(document.activeElement).toBe(links()[1]);
      await press("u");
      expect(state.calls[1]).toEqual({
        name: "articles:restore",
        args: { articleId: "a", expectedFinishedAt: 17 },
      });
      // Nothing left to undo
      await press("u");
      expect(state.calls).toHaveLength(2);
    });

    it("undoes an archive in the place it was made, online or offline", async () => {
      await render();
      await press("j");
      await press("x");
      const connection = vi
        .spyOn(navigator, "onLine", "get")
        .mockReturnValue(false);
      await press("u");
      expect(state.enqueue).toHaveBeenLastCalledWith({
        type: "article.restore",
        articleId: "a",
        expectedFinishedAt: 17,
      });
      await press("x");
      await press("u");
      const { expectedFinishedAt, ...undo } =
        state.enqueue.mock.lastCall?.[0] ?? {};
      expect(undo.type).toBe("article.restore");
      expect(expectedFinishedAt).toBeUndefined();
      connection.mockRestore();
    });

    it("s saves the focused row, and unsaves one already saved", async () => {
      state.saved = ["b"];
      await render();
      await press("j");
      await press("s");
      expect(state.calls.at(-1)).toEqual({
        name: "savedArticles:save",
        args: { articleId: "a" },
      });
      await press("j");
      await press("s");
      expect(state.calls.at(-1)).toEqual({
        name: "savedArticles:unsave",
        args: { articleId: "b" },
      });
    });

    it("does nothing with no row focused, or while typing", async () => {
      await render();
      await press("x");
      const input = document.body.appendChild(document.createElement("input"));
      input.focus();
      await press("j", input);
      await press("x", input);
      expect(state.calls).toEqual([]);
      expect(document.activeElement).toBe(input);
    });
  });
});
