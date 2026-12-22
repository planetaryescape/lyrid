// @vitest-environment happy-dom
import { getFunctionName } from "convex/server";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AiProviders } from "./ai-providers";

const fixture = vi.hoisted(() => ({
  results: {} as Record<string, unknown>,
}));
vi.mock("convex/react", () => ({
  useAction: () => vi.fn(),
  useMutation: () => vi.fn(),
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) =>
    fixture.results[getFunctionName(ref)],
}));

const scroll = vi.fn();
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.scrollIntoView = scroll;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  scroll.mockClear();
  fixture.results = {};
  window.location.hash = "";
  vi.unstubAllGlobals();
});

const render = () => act(async () => root.render(<AiProviders />));
const load = () => {
  fixture.results = {
    "providerCredentials:list": [],
    "providerCredentials:capabilities": { text: false, providers: [] },
  };
};

it("moves to the section once its settings load, and only once", async () => {
  window.location.hash = "#ai-providers";
  await render();
  expect(scroll).not.toHaveBeenCalled();
  load();
  await render();
  await render();
  expect(scroll).toHaveBeenCalledTimes(1);
});

it("leaves the page alone when the link points elsewhere", async () => {
  load();
  await render();
  expect(scroll).not.toHaveBeenCalled();
});
