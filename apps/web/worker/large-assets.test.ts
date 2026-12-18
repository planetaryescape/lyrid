import { expect, test } from "vitest";
import { serveLargeAsset } from "./large-assets";

const model = "https://reader.example.org/phonon/0.8.1-en/model.q8.gguf";

test("the worker streams all parts in order without passing reader credentials", async () => {
  const response = await serveLargeAsset(
    new Request(model, { headers: { Cookie: "fixture=private" } }),
    {
      fetch(request) {
        expect(request.headers.has("Cookie")).toBe(false);
        return new Response(request.url.slice(-1));
      },
    },
  );
  expect(response?.status).toBe(200);
  expect(await response?.text()).toBe("012");
});

test("a missing part cannot be cached as a complete model", async () => {
  const response = await serveLargeAsset(new Request(model), {
    fetch(request) {
      return new Response(null, {
        status: request.url.endsWith(".part1") ? 404 : 200,
      });
    },
  });
  expect(response?.status).toBe(502);
  expect(response?.headers.has("Cache-Control")).toBe(false);
});

test("other paths fall through to the reader", async () => {
  const response = await serveLargeAsset(new Request(`${model}.part0`), {
    fetch() {
      throw new Error("Unexpected asset request");
    },
  });
  expect(response).toBeUndefined();
});
