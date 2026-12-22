// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReportedLinks } from "./reported-links";

const mocks = vi.hoisted(() => ({ rows: [] as unknown[], decide: vi.fn() }));
vi.mock("convex/react", () => ({
  useQuery: () => mocks.rows,
  useMutation: () => mocks.decide,
}));

const row = {
  articleId: "a1",
  title: "A post",
  email: "reader@example.com",
  tokens: ["one"],
  takenDown: false,
  reports: [{ _id: "r1", reason: "copyright", detail: "Mine", createdAt: 1 }],
};
let root: Root;
const render = () => act(async () => root.render(<ReportedLinks />));
const press = (name: string) =>
  act(async () =>
    [...document.querySelectorAll("button")]
      .find((button) => button.textContent === name)
      ?.click(),
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.getElementById("root") as HTMLElement);
  mocks.decide.mockReset().mockResolvedValue(null);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it("takes a page down only after a second press", async () => {
  mocks.rows = [row];
  await render();
  expect(document.body.textContent).toContain("It copies my work: Mine");
  await press("Take down");
  expect(mocks.decide).not.toHaveBeenCalled();
  await press("Take down");
  expect(mocks.decide).toHaveBeenCalledExactlyOnceWith({
    articleId: "a1",
    decision: "take_down",
  });
});

it("puts a page back and has no link to a page that is down", async () => {
  mocks.rows = [{ ...row, takenDown: true, reports: [] }];
  await render();
  expect(document.querySelector("a")).toBeNull();
  await press("Put back");
  expect(mocks.decide).toHaveBeenCalledWith({
    articleId: "a1",
    decision: "put_back",
  });
});
