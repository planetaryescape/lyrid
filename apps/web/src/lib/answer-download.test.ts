import { afterEach, expect, it, vi } from "vitest";
import { downloadModel } from "./answer-download";

const model = {
  size: 3,
  url: "https://models.example/reader",
  digest: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
};
function setup(initial = "", free = 100_000_000) {
  const data = Array.from(new TextEncoder().encode(initial));
  const file = {
    read(out: Uint8Array, { at }: { at: number }) {
      const part = data.slice(at, at + out.length);
      out.set(part);
      return part.length;
    },
    write(chunk: Uint8Array, { at }: { at: number }) {
      data.splice(at, chunk.length, ...chunk);
      return chunk.length;
    },
    getSize: () => data.length,
    close: vi.fn(),
    truncate: (length: number) => {
      data.length = length;
    },
    flush: vi.fn(),
  };
  const progress = vi.fn();
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal("navigator", {
    storage: { estimate: async () => ({ quota: free, usage: data.length }) },
  });
  vi.stubGlobal("fetch", request);
  return {
    run: () => downloadModel(file, progress, model),
    file,
    request,
    progress,
    text: () => String.fromCharCode(...data),
  };
}
afterEach(() => vi.unstubAllGlobals());

it("keeps a partial file, asks for just the missing bytes and verifies the whole download", async () => {
  const { run, request, progress, text, file } = setup();
  request.mockResolvedValueOnce(new Response("ab"));
  await expect(run()).rejects.toThrow("download");
  expect(text()).toBe("ab");
  expect(file.flush).toHaveBeenCalled();
  request.mockResolvedValueOnce(
    new Response("c", {
      status: 206,
      headers: { "Content-Range": "bytes 2-2/3" },
    }),
  );
  await run();
  expect(request).toHaveBeenLastCalledWith(
    model.url,
    expect.objectContaining({
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: { Range: "bytes=2-" },
    }),
  );
  expect(progress).toHaveBeenLastCalledWith(100);
  expect(file.close).toHaveBeenCalledTimes(2);
  expect(text()).toBe("abc");
});

it("restarts from zero when the host returns the full file", async () => {
  const { run, request, text } = setup("xx");
  request.mockResolvedValue(new Response("abc"));
  await run();
  expect(text()).toBe("abc");
});

it("rejects the wrong range without losing good bytes", async () => {
  const { run, request, text, file } = setup("a");
  request.mockResolvedValue(
    new Response("bc", {
      status: 206,
      headers: { "Content-Range": "bytes 2-3/4" },
    }),
  );
  await expect(run()).rejects.toThrow("download");
  expect(text()).toBe("a");
  expect(file.close).toHaveBeenCalledOnce();
});

it.each(["abcx", "xyz"])(
  "never publishes an invalid file (%s)",
  async (body) => {
    const { run, request, text, progress } = setup();
    request.mockResolvedValue(new Response(body));
    await expect(run()).rejects.toThrow("verification");
    expect(text()).toBe("");
    expect(progress).not.toHaveBeenCalledWith(100);
  },
);
it("detects a corrupted prefix before committing the last chunk", async () => {
  const { run, request, text } = setup("x");
  request.mockResolvedValue(
    new Response("bc", {
      status: 206,
      headers: { "Content-Range": "bytes 1-2/3" },
    }),
  );
  await expect(run()).rejects.toThrow("verification");
  expect(text()).toBe("");
});

it("checks storage before making a request and releases the file on failure", async () => {
  const { run, request, text, file } = setup("a", 12);
  await expect(run()).rejects.toThrow("storage");
  expect(request).not.toHaveBeenCalled();
  expect(text()).toBe("a");
  expect(file.close).toHaveBeenCalledOnce();
});

it("flushes and closes the file cleanly when aborted via signal", async () => {
  const { file, progress } = setup("a");
  const controller = new AbortController();
  controller.abort(new DOMException("Cancelled", "AbortError"));
  await expect(
    downloadModel(file, progress, model, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(file.flush).toHaveBeenCalledOnce();
  expect(file.close).toHaveBeenCalledOnce();
});
