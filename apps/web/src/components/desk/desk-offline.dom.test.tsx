// @vitest-environment happy-dom
import { MotionGlobalConfig } from "framer-motion";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import DeskRoute from "./desk";

vi.mock("@/lib/offline/context", () => ({
  useOffline: () => ({
    status: { isOfflineMode: true },
    outbox: [],
    articles: [
      {
        articleId: "article-1",
        isBook: false,
        createdAt: 1,
        article: { title: "Half read", estimatedReadMinutes: 10 },
        resume: { percent: 40, paragraphIndex: 7, lastActivityAt: 2 },
      },
    ],
  }),
}));
vi.mock("convex/react", () => ({
  useConvex: () => ({ prewarmQuery: vi.fn() }),
  useQuery: () => undefined,
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }),
}));
vi.mock("@/components/article-finder", () => ({ ArticleFinder: () => null }));
vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
MotionGlobalConfig.skipAnimations = true;

it("offers the half-read article when no live answer can arrive", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => root.render(<DeskRoute />));

  const link = host.querySelector('a[href="/read/article-1?p=7"]');
  expect(link?.textContent).toContain("Half read");
  expect(link?.textContent).toContain("6 min left");
  await act(async () => root.unmount());
});
