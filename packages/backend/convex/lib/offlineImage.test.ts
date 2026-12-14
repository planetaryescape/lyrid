import { describe, expect, it, vi } from "vitest";
import { articleImageUrls, MAX_ARTICLE_IMAGES } from "./articleImages";
import { fetchPublisherImage, MAX_IMAGE_BYTES } from "./offlineImage";

const signal = new AbortController().signal;
const image = (body: BodyInit = "pixels", headers = {}) =>
  new Response(body, { headers: { "content-type": "image/png", ...headers } });
const redirect = (location: string) =>
  new Response(null, { status: 302, headers: { location } });

describe("articleImageUrls", () => {
  it("reads picture addresses the way the page requests them", () => {
    expect(
      articleImageUrls(`
        <img alt="a > b" src="https://a.example.com/1.png?w=1&amp;h=2">
        <IMG src='http://b.example.com/2.jpg#top'/>
        <img data-src="https://c.example.com/lazy.png" src=//c.example.com/3.gif>
        <img src="https://a.example.com/1.png?w=1&amp;h=2">
      `),
    ).toEqual([
      "https://a.example.com/1.png?w=1&h=2",
      "https://b.example.com/2.jpg",
      "https://c.example.com/3.gif",
    ]);
  });

  it("takes the address from the picture's own src", () => {
    expect(
      articleImageUrls(
        `<img alt="src='https://wrong.example.com/x.png'" data-note='src="https://other.example.com/y.png"' SRC="https://cdn.example.com/right.png" src="https://late.example.com/z.png">`,
      ),
    ).toEqual(["https://cdn.example.com/right.png"]);
  });

  it("reads character references the way a browser does", () => {
    expect(
      articleImageUrls(
        `<img src="https://cdn.example.com/a&#63;w=1&#x26;h=2&amp;amp;q=&quot;">`,
      ),
    ).toEqual(["https://cdn.example.com/a?w=1&h=2&amp;q=%22"]);
  });

  it.each([
    "/relative.png",
    "data:image/png;base64,AAAA",
    "javascript:alert(1)",
    "https://user:secret@example.com/a.png",
    "https://example.com:8443/a.png",
    "http://localhost/a.png",
    "http://127.0.0.1/a.png",
    "http://2130706433/a.png",
    "http://169.254.169.254/latest",
    "http://[::1]/a.png",
    "https://printer.local/a.png",
    "https://intranet/a.png",
  ])("ignores %s", (source) => {
    expect(articleImageUrls(`<img src="${source}">`)).toEqual([]);
  });

  it("stops at the limit for one article", () => {
    const html = Array.from(
      { length: MAX_ARTICLE_IMAGES + 5 },
      (_, index) => `<img src="https://a.example.com/${index}.png">`,
    ).join("");
    expect(articleImageUrls(html)).toHaveLength(MAX_ARTICLE_IMAGES);
  });
});

describe("fetchPublisherImage", () => {
  const source = "https://a.example.com/1.png";

  it("follows a redirect to another public address", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(redirect("https://b.example.com/2.png"))
      .mockResolvedValueOnce(image());
    const response = await fetchPublisherImage(source, signal, fetcher);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("pixels");
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      source,
      "https://b.example.com/2.png",
    ]);
  });

  it("does not follow a redirect to a private address", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(redirect("http://169.254.169.254/latest"));
    const response = await fetchPublisherImage(source, signal, fetcher);
    expect(response.status).toBe(404);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("gives up on endless redirects", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => redirect(source));
    expect((await fetchPublisherImage(source, signal, fetcher)).status).toBe(
      404,
    );
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it.each([
    [
      "a page instead of a picture",
      image("<html>", { "content-type": "text/html" }),
      404,
    ],
    ["a missing picture", new Response(null, { status: 404 }), 404],
    ["a publisher that is down", new Response(null, { status: 503 }), 502],
    [
      "a picture that declares too many bytes",
      image("x", { "content-length": String(MAX_IMAGE_BYTES + 1) }),
      413,
    ],
    [
      "a picture that sends too many bytes",
      image(new Uint8Array(MAX_IMAGE_BYTES + 1)),
      413,
    ],
  ])("refuses %s", async (_name, answer, status) => {
    const response = await fetchPublisherImage(
      source,
      signal,
      async () => answer,
    );
    expect(response.status).toBe(status);
  });
});
