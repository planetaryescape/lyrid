// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AiFailure } from "./connect-service";

const fixture = vi.hoisted(() => ({
  capabilities: undefined as { text: boolean } | undefined,
  native: false,
}));
vi.mock("convex/react", () => ({ useQuery: () => fixture.capabilities }));
vi.mock("@/lib/ios-reader", () => ({
  useNativeReader: () => fixture.native,
}));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  fixture.capabilities = { text: false };
  fixture.native = false;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const render = () =>
  act(async () =>
    root.render(
      <AiFailure>
        <p>It failed.</p>
      </AiFailure>,
    ),
  );

it("offers the way to connect a service, then the failure once one is connected", async () => {
  await render();
  expect(host.textContent).not.toContain("It failed.");
  expect(host.querySelector("a")?.getAttribute("href")).toBe(
    "/account/services#ai-providers",
  );
  fixture.capabilities = { text: true };
  await render();
  expect(host.textContent).toBe("It failed.");
});

it("keeps the failure in the iPhone app, which has its own settings", async () => {
  fixture.native = true;
  await render();
  expect(host.textContent).toBe("It failed.");
});

it("keeps the failure while it is not known whether a service is connected", async () => {
  fixture.capabilities = undefined;
  await render();
  expect(host.textContent).toBe("It failed.");
});
