import type { ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DevicePage from "./device/page";
import AccountPage from "./page";
import ReadingSettingsPage from "./reading/page";
import ServicesPage from "./services/page";

const state = vi.hoisted(() => ({ isOwner: true, pathname: "/account" }));

vi.mock("next/navigation", () => ({
  usePathname: () => state.pathname,
  useRouter: () => ({ replace: vi.fn() }),
}));

vi.mock("@lyrid/backend/convex/_generated/api", () => ({
  api: new Proxy(
    {},
    {
      get: (_, ns) =>
        new Proxy({}, { get: (_t, fn) => `${String(ns)}.${String(fn)}` }),
    },
  ),
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: unknown) => {
    if (ref === "auth.currentReader")
      return { email: "bk@example.com", isOwner: state.isOwner };
    if (ref === "providerCredentials.capabilities")
      return { chatgptAvailable: false };
    if (ref === "providerCredentials.list") return [];
    return undefined;
  },
  useMutation: () => vi.fn(),
  useAction: () => vi.fn(),
}));
vi.mock("@/lib/auth-client", () => ({
  authClient: {
    useSession: () => ({ data: { user: { email: "bk@example.com" } } }),
    useListPasskeys: () => ({ data: [], refetch: vi.fn() }),
    signOut: vi.fn(),
  },
}));

const html = (Page: ComponentType = AccountPage) =>
  renderToStaticMarkup(<Page />);
const sections = (page: string) =>
  [...page.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((match) => match[1]);
const menu = (page: string) => {
  const nav =
    page.match(/<nav aria-label="Settings"[\s\S]*?<\/nav>/)?.[0] ?? "";
  return [...nav.matchAll(/href="([^"]+)"[^>]*>([^<]+)</g)].map(
    ([, href, label]) => [href, label],
  );
};

describe("settings", () => {
  beforeEach(() => {
    state.isOwner = true;
    state.pathname = "/account";
  });

  it("shows the same menu on every page, with Readers for the owner only", () => {
    const pages = [
      ["/account", "Account"],
      ["/account/reading", "Reading"],
      ["/account/services", "AI and voices"],
      ["/feeds", "Sources"],
      ["/account/device", "This device"],
    ];
    for (const Page of [
      AccountPage,
      ReadingSettingsPage,
      ServicesPage,
      DevicePage,
    ])
      expect(menu(html(Page))).toEqual([...pages, ["/readers", "Readers"]]);
    state.isOwner = false;
    expect(menu(html())).toEqual(pages);
  });

  it("marks the page it is on", () => {
    state.pathname = "/account/services";
    expect(html(ServicesPage).match(/aria-current="page"[^>]*>[^<]+/g)).toEqual(
      [expect.stringContaining(">AI and voices")],
    );
  });

  it("keeps each group of settings on one page", () => {
    state.isOwner = false;
    expect(sections(html())).toEqual([
      "Signed in",
      "Signing in",
      "Delete my account",
    ]);
    expect(sections(html(ReadingSettingsPage))).toEqual([
      "Look, text and answers",
      "Bible reading",
    ]);
    expect(sections(html(ServicesPage))).toEqual([
      "AI providers and models",
      "Reading aloud",
    ]);
    expect(sections(html(DevicePage))).toEqual([
      "Offline reading",
      "Touch feedback",
    ]);
  });

  it("keeps the anchors that other pages link to", () => {
    state.isOwner = false;
    expect(html()).toContain('id="delete-account"');
    expect(html(ServicesPage)).toContain('id="ai-providers"');
    expect(html(ServicesPage)).toContain('id="voice-providers"');
  });

  it("shows who is signed in, with Sign out beside it", () => {
    const page = html();
    expect(page.indexOf("bk@example.com")).toBeLessThan(
      page.indexOf(">Sign out<"),
    );
    expect(page.indexOf(">Sign out<")).toBeLessThan(
      page.indexOf(">Signing in</h2>"),
    );
  });

  it("hides Delete account from the owner", () => {
    expect(html()).not.toContain("Delete my account");
  });
});
