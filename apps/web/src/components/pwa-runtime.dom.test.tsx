// @vitest-environment happy-dom
import * as Popover from "@radix-ui/react-popover";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InstallAppContent, useInstallPrompt } from "./install-app";
import { type InstallPrompt, PwaRuntime } from "./pwa-runtime";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("memoizes viewport writes, coalesces in rAF, uses passive scroll, and captures install prompt at root", async () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
    frames.push(cb),
  );
  vi.stubGlobal("cancelAnimationFrame", () => {});

  const visual = Object.assign(new EventTarget(), {
    height: 800,
    offsetTop: 0,
    scale: 1,
  });
  const addSpy = vi.spyOn(visual, "addEventListener");
  vi.stubGlobal("visualViewport", visual);
  vi.stubGlobal("innerHeight", 800);
  const setPropSpy = vi.spyOn(document.documentElement.style, "setProperty");

  await act(async () => root.render(<PwaRuntime />));
  expect(setPropSpy).toHaveBeenCalledTimes(3);
  expect(addSpy).toHaveBeenCalledWith("scroll", expect.any(Function), {
    passive: true,
  });

  setPropSpy.mockClear();
  visual.dispatchEvent(new Event("scroll"));
  visual.dispatchEvent(new Event("resize"));
  expect(frames).toHaveLength(1);
  frames.shift()?.(0);
  expect(setPropSpy).not.toHaveBeenCalled();

  visual.height = 500;
  visual.dispatchEvent(new Event("resize"));
  frames.shift()?.(0);
  expect(setPropSpy).toHaveBeenCalledWith("--app-viewport-height", "500px");
  expect(setPropSpy).toHaveBeenCalledWith("--app-keyboard-inset", "300px");
  expect(setPropSpy).toHaveBeenCalledTimes(2);

  const deferred = Object.assign(new Event("beforeinstallprompt"), {
    prompt: vi.fn(async () => {}),
    userChoice: Promise.resolve({ outcome: "accepted" as const }),
  }) as InstallPrompt;
  const preventSpy = vi.spyOn(deferred, "preventDefault");
  window.dispatchEvent(deferred);
  expect(preventSpy).toHaveBeenCalledOnce();

  function Probe() {
    const { installed, prompt, clearPrompt } = useInstallPrompt();
    return (
      <div data-installed={String(installed)}>
        <Popover.Root open>
          <Popover.Anchor />
          <InstallAppContent
            prompt={prompt}
            clearPrompt={clearPrompt}
            onDone={() => {}}
          />
        </Popover.Root>
      </div>
    );
  }

  await act(async () =>
    root.render(
      <>
        <PwaRuntime />
        <Probe />
      </>,
    ),
  );
  const heading = document.querySelector("h2");
  const content = document.querySelector("[aria-labelledby]");
  expect(heading?.id).toBeTruthy();
  expect(content?.getAttribute("aria-labelledby")).toBe(heading?.id);
  expect(document.body.textContent).toContain("Install app");

  await act(async () => {
    window.dispatchEvent(new Event("appinstalled"));
  });
  expect(
    host.querySelector("[data-installed]")?.getAttribute("data-installed"),
  ).toBe("true");
});
