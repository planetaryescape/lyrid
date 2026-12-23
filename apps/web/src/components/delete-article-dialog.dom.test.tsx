// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DeleteArticleDialog } from "./delete-article-dialog";

const mocks = vi.hoisted(() => ({ remove: vi.fn(), preview: {} as unknown }));

vi.mock("convex/react", () => ({
  useQuery: () => mocks.preview,
  useMutation: () => mocks.remove,
}));
vi.mock("@lyrid/backend/convex/_generated/api", () => ({
  api: { articles: { deletionPreview: "preview", remove: "remove" } },
}));

const empty = {
  highlights: 0,
  userNotes: 0,
  companionThreads: 0,
  impressions: 0,
  reflections: 0,
  partial: false,
  fromFeed: false,
  inReader: false,
  shared: false,
};
const onClose = vi.fn();
const opener = { current: null as HTMLElement | null };
const onDeleted = vi.fn();
let root: Root;

const render = (unsent = 0) =>
  act(async () =>
    root.render(
      <DeleteArticleDialog
        articleId={"a1" as never}
        title="A post"
        isBook={false}
        unsent={unsent}
        returnFocus={opener}
        onClose={onClose}
        onDeleted={onDeleted}
      />,
    ),
  );
const button = (name: string) => {
  const found = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === name,
  );
  if (!found) throw new Error(`No button named ${name}`);
  return found;
};
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root") as HTMLElement);
  mocks.remove.mockReset().mockResolvedValue(null);
  mocks.preview = empty;
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("the delete confirmation", () => {
  it("counts what the reader will lose and where the article stays", async () => {
    mocks.preview = {
      ...empty,
      highlights: 3,
      userNotes: 1,
      impressions: 1,
      fromFeed: true,
      inReader: true,
    };
    await render();
    expect(text()).toContain(
      "This also deletes 3 highlights, 1 note, and your rating and comments.",
    );
    expect(text()).toContain("The copy in Readwise Reader stays");
    expect(text()).toContain(
      "Lyrid won’t add it again from your feeds and Readwise Reader.",
    );
  });

  it("says that share links stop only when some are open", async () => {
    await render();
    expect(text()).not.toContain("share links");
    mocks.preview = { ...empty, shared: true };
    await render();
    expect(text()).toContain("Its share links stop working.");
  });

  it("gives no false total when there is too much to count", async () => {
    mocks.preview = { ...empty, highlights: 40, partial: true };
    await render();
    expect(text()).not.toContain("40");
    expect(text()).toContain("all your highlights, notes, saved answers");
  });

  it("says that work this device has not sent goes too", async () => {
    await render(2);
    expect(text()).toContain("2 changes on this device were not sent yet.");
    expect(text()).not.toContain("You have no highlights or notes in it.");
  });

  it("does not send the deletion after the connection is lost", async () => {
    await render();
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await act(async () => button("Delete article").click());
    online.mockRestore();
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(button("Keep").disabled).toBe(false);
    expect(document.querySelector("[role=alert]")?.textContent).toBe(
      "Reconnect to delete this article.",
    );
  });

  it("waits for the count, and starts on Keep", async () => {
    mocks.preview = undefined;
    await render();
    expect(button("Delete article").disabled).toBe(true);
    expect(document.activeElement).toBe(button("Keep"));
    await act(async () => button("Keep").click());
    expect(onClose).toHaveBeenCalledOnce();
    expect(mocks.remove).not.toHaveBeenCalled();
  });

  it("returns focus to the menu button when the menu item is gone", async () => {
    const item = document.createElement("button");
    const menuButton = document.createElement("button");
    document.body.append(item, menuButton);
    opener.current = menuButton;
    item.focus();
    await render();
    item.remove();
    await act(async () => root.render(null));
    expect(document.activeElement).toBe(menuButton);
  });

  it("reports the deletion only after the server accepts it", async () => {
    mocks.remove.mockRejectedValueOnce(new Error("Network"));
    await render();
    await act(async () => button("Delete article").click());
    expect(onDeleted).not.toHaveBeenCalled();
    expect(document.querySelector("[role=alert]")?.textContent).toBe(
      "Couldn’t delete this article. Try again.",
    );
    await act(async () => button("Delete article").click());
    expect(mocks.remove).toHaveBeenLastCalledWith({ articleId: "a1" });
    expect(onDeleted).toHaveBeenCalledOnce();
  });
});
