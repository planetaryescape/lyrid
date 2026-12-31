import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { secondReaderTest, TEST_ENCRYPTION_KEY } from "../test/owner";
import { api } from "./_generated/api";

const modules = import.meta.glob("./**/*.ts");

beforeEach(() => {
  vi.stubEnv("PROVIDER_KEYS_ENCRYPTION_KEY", TEST_ENCRYPTION_KEY);
  vi.stubEnv("INSTAPAPER_CLIENT_ID", "example-client");
  vi.stubEnv("INSTAPAPER_CLIENT_SECRET", "example-secret");
  vi.stubEnv("INSTAPAPER_APPROVED", "false");
  vi.stubEnv("SITE_URL", "https://reader.example");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Instapaper v2", () => {
  it("links a personal token to the owner's library and only reads the requested list", async () => {
    const { owner, reader, t } = await secondReaderTest(modules);
    const fetchList = vi.fn(async (_input: URL, _options: RequestInit) =>
      Response.json({
        bookmarks: [
          {
            url: "https://example.org",
            title: "Text",
            time: 1600000000,
            tags: [{ name: "Words" }],
          },
          { url: null, title: "Private" },
        ],
        total: 2,
      }),
    );
    vi.stubGlobal("fetch", fetchList);
    const token = "example-personal-credential";
    await expect(
      reader.action(api.instapaper.connectPersonal, { token }),
    ).rejects.toThrow(/isn’t available/);
    expect(fetchList).not.toHaveBeenCalled();
    await owner.action(api.instapaper.connectPersonal, { token });
    expect(await owner.query(api.instapaper.status, {})).toMatchObject({
      connected: true,
      personal: true,
    });
    expect(
      JSON.stringify(
        await t.run((ctx) => ctx.db.query("instapaperLinks").collect()),
      ),
    ).not.toContain(token);
    const result = await owner.action(api.instapaper.page, {
      section: "archive",
      offset: 100,
    });
    const [url, options] = fetchList.mock.calls[1];
    expect(url.href).toBe(
      "https://www.instapaper.com/api/2/bookmarks?section=archive&offset=100&limit=100",
    );
    expect(options).toMatchObject({
      redirect: "error",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(result.entries[0]).toMatchObject({
      url: "https://example.org",
      tags: ["Words"],
      archived: true,
      savedAt: 1600000000000,
    });
    expect(result.entries[1].url).toBe("");
    await owner.mutation(api.instapaper.disconnect, {});
    await expect(
      owner.action(api.instapaper.page, { section: "liked", offset: 0 }),
    ).rejects.toThrow(/Connect Instapaper/);
    expect(fetchList).toHaveBeenCalledTimes(2);
  });

  it.each([
    [401, /Reconnect/],
    [403, /CSV/],
  ] as const)(
    "explains access denied with HTTP %i",
    async (status, message) => {
      const { owner } = await secondReaderTest(modules);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response(null, { status })),
      );
      await expect(
        owner.action(api.instapaper.connectPersonal, { token: "refused" }),
      ).rejects.toThrow(message);
    },
  );

  it("only lists folders on request and uses folder IDs without changing reading state", async () => {
    const { owner, reader } = await secondReaderTest(modules);
    const folders = [
      { id: 99, title: "Essays", position: 3 },
      { id: 12, title: "Read", position: 5 },
    ];
    const request = vi.fn(async (url: URL) =>
      url.pathname.endsWith("/folders")
        ? Response.json({ folders })
        : Response.json({
            bookmarks: [
              { title: "A", archived: true, url: "https://example.org" },
            ],
            total: 1,
          }),
    );
    vi.stubGlobal("fetch", request);
    await owner.action(api.instapaper.connectPersonal, { token: "access" });
    await expect(reader.action(api.instapaper.folders, {})).rejects.toThrow(
      /Connect/,
    );
    expect(request).toHaveBeenCalledTimes(1);
    expect(await owner.action(api.instapaper.folders, {})).toEqual([
      { id: 99, title: "Essays" },
      { id: 12, title: "Read" },
    ]);
    expect(request.mock.calls[1][0].href).toBe(
      "https://www.instapaper.com/api/2/folders",
    );
    const result = await owner.action(api.instapaper.page, {
      offset: 100,
      section: 99,
    });
    expect(result.entries[0].archived).toBe(true);
    expect(Object.fromEntries(request.mock.calls[2][0].searchParams)).toEqual({
      section: "folder",
      folder_id: "99",
      offset: "100",
      limit: "100",
    });
    await expect(
      owner.action(api.instapaper.page, { offset: 0, section: -1 }),
    ).rejects.toThrow(/folder/);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("binds the callback to one reader, one attempt and one registered redirect", async () => {
    const { reader, owner } = await secondReaderTest(modules);
    await expect(reader.action(api.instapaper.start, {})).rejects.toThrow(
      /isn’t available/,
    );
    vi.stubEnv("INSTAPAPER_APPROVED", "true");
    const exchange = vi.fn(async (_url: URL, _options: RequestInit) =>
      Response.json({ access_token: "example-token", token_type: "Bearer" }),
    );
    vi.stubGlobal("fetch", exchange);
    const url = new URL(await reader.action(api.instapaper.start, {}));
    expect(url.origin + url.pathname).toBe(
      "https://www.instapaper.com/oauth2/authorize",
    );
    const state = url.searchParams.get("state") ?? "";
    const callback = { state, code: "returned-code", denied: false };
    expect(await owner.action(api.instapaper.complete, callback)).toBe(
      "expired",
    );
    expect(exchange).not.toHaveBeenCalled();
    expect(await reader.action(api.instapaper.complete, callback)).toBe(
      "connected",
    );
    const [target, options] = exchange.mock.calls[0];
    expect(target.href).toBe("https://www.instapaper.com/oauth2/token");
    expect(
      Object.fromEntries(new URLSearchParams(String(options.body))),
    ).toEqual({
      client_id: "example-client",
      client_secret: "example-secret",
      code: "returned-code",
      redirect_uri: "https://reader.example/api/instapaper/callback",
    });
    expect(await reader.action(api.instapaper.complete, callback)).toBe(
      "expired",
    );
    expect(exchange).toHaveBeenCalledTimes(1);
    expect(await owner.query(api.instapaper.status, {})).toMatchObject({
      connected: false,
    });
    vi.stubEnv("INSTAPAPER_APPROVED", "false");
    await expect(
      reader.action(api.instapaper.page, { section: "home", offset: 0 }),
    ).rejects.toThrow(/Connect/);
    await reader.mutation(api.instapaper.disconnect, {});
  });

  it("never exchanges a cancelled or expired code", async () => {
    vi.useFakeTimers();
    const { owner } = await secondReaderTest(modules);
    const exchange = vi.fn();
    vi.stubGlobal("fetch", exchange);
    const begin = async () =>
      new URL(await owner.action(api.instapaper.start, {})).searchParams.get(
        "state",
      ) ?? "";
    expect(
      await owner.action(api.instapaper.complete, {
        state: await begin(),
        denied: true,
      }),
    ).toBe("denied");
    const state = await begin();
    vi.advanceTimersByTime(11 * 60_000);
    expect(
      await owner.action(api.instapaper.complete, {
        state,
        code: "late",
        denied: false,
      }),
    ).toBe("expired");
    expect(exchange).not.toHaveBeenCalled();
  });
});
