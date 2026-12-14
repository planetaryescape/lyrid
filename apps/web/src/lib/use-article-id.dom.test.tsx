// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useArticleId } from "./use-article-id";

const route = vi.hoisted(() => ({ param: "", pathname: "" }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ articleId: route.param }),
  usePathname: () => route.pathname,
}));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

function ArticleId() {
  return <p>{useArticleId()}</p>;
}

it("opens the article in the address when the cached page was saved for another", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const visit = async (param: string, pathname: string) => {
    Object.assign(route, { param, pathname });
    await act(async () => root.render(<ArticleId key={pathname} />));
    return host.textContent;
  };

  expect(await visit("_offline", "/read/alpha")).toBe("alpha");
  expect(await visit("beta", "/read/alpha")).toBe("alpha");
  expect(await visit("beta", "/read/beta")).toBe("beta");
  await act(async () => root.unmount());
});

it("follows the address from a cached page to the article it was saved for", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  Object.assign(route, { param: "beta", pathname: "/read/alpha" });
  await act(async () => root.render(<ArticleId />));
  expect(host.textContent).toBe("alpha");

  Object.assign(route, { param: "beta", pathname: "/read/beta" });
  await act(async () => root.render(<ArticleId />));
  expect(host.textContent).toBe("beta");
  await act(async () => root.unmount());
});
