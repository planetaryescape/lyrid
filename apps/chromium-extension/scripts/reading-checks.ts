import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Frame, Page, WebWorker } from "puppeteer-core";
import { pages, regular, seeded } from "../fixtures/pages";
import type { Surface, ToFrame } from "../src/reading/bridge";
import { privateText, type SavedHighlight } from "./reading-server";

declare global {
  interface Window {
    observed?: {
      surface?: Surface;
      placed?: Record<string, number | null>;
      start?: Extract<ToFrame, { type: "start" }>;
      elapsed?: number;
    };
    shift: number;
    clickTime: number;
    paintTime: number;
  }
}

export function observeBridge() {
  window.observed = {};
  window.addEventListener("message", (event) => {
    const port = event.ports[0];
    if (event.data?.type !== "lyrid-reading" || !port) return;
    const observed = window.observed!;
    const post = port.postMessage.bind(port);
    let start = 0;
    port.postMessage = (message) => {
      if (message.type === "anchors") start = performance.now();
      post(message);
    };
    port.addEventListener("message", ({ data }: MessageEvent<ToFrame>) => {
      if (data.type === "surface") observed.surface = data.surface;
      if (data.type === "placed") {
        observed.placed = data.tops;
        if (start) observed.elapsed = performance.now() - start;
        start = 0;
      }
      if (data.type === "start") observed.start = data;
    });
  });
}

type Test = {
  page: Page;
  worker: WebWorker;
  articles: string;
  id: string;
  shots?: string;
  check: (name: string, condition: boolean) => void;
  wait: (
    what: string,
    predicate: () => Promise<boolean>,
    timeout?: number,
  ) => Promise<void>;
  activate: () => Promise<void>;
  select: (index: number) => Promise<string>;
  click: (label: string) => Promise<void>;
};
function readingFrame(page: Page, id: string, view: string) {
  return page.waitForFrame(
    (frame) =>
      frame
        .url()
        .startsWith(`chrome-extension://${id}/reading.html#view=${view}`),
    { timeout: 5000 },
  );
}

async function surface(frame: Frame) {
  return frame.evaluate(() => window.observed);
}

export async function pageChecks(test: Test) {
  const { page, articles, id, check, wait, activate } = test;
  const output = test.shots;
  if (output) await mkdir(output, { recursive: true });
  for (const config of pages) {
    const name = config.name;
    await page.setViewport({
      width: "width" in config ? config.width : 1440,
      height: 900,
    });
    await page.goto(`${articles}/pages/${name}`);
    const before = await page.evaluate(() => {
      window.shift = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          window.shift += (entry as PerformanceEntry & { value: number }).value;
        }
      }).observe({ type: "layout-shift" });
      return document.documentElement.scrollWidth;
    });
    await activate();
    await page.keyboard.press("Escape");
    const margin = await readingFrame(page, id, "margin");
    try {
      await wait(
        `${name} anchors`,
        async () => !!(await surface(margin))?.placed?.["mark:seed-1"],
        4500,
      );
    } catch (error) {
      check(
        name +
          " " +
          String(error) +
          " " +
          (await margin.evaluate(() => document.body.innerText.slice(0, 120))),
        false,
      );
    }
    await Bun.sleep(125);
    const activationShift = await page.evaluate(() => window.shift);
    if (name === "rerender") {
      await page.evaluate(() =>
        document
          .querySelector("#p2")!
          .replaceChildren("The publisher removed this line."),
      );
      await wait(
        "ambiguous remaining duplicate",
        async () => {
          const tops = (await surface(margin))?.placed;
          return tops?.["mark:seed-2"] === null && tops["mark:seed-3"] === null;
        },
        3000,
      );
      check(
        "two identical paragraphs never share the sole surviving copy",
        (await surface(margin))?.placed?.["mark:seed-2"] === null,
      );
      await page.evaluate(() =>
        document
          .querySelector("#p2")!
          .replaceChildren(document.querySelector("#p3")!.textContent!),
      );
      await page.evaluate(() => {
        const paragraph = document.querySelector("#p1")!;
        paragraph.replaceChildren("Loading…");
      });
      await wait(
        "stale range removed",
        async () => (await surface(margin))?.placed?.["mark:seed-1"] === null,
        3000,
      );
      await page.evaluate((text) => {
        const node = document.querySelector("#p1")!;
        node.replaceChildren(text.slice(0, 7), text.slice(7));
        const spacer = document.createElement("div");
        spacer.style.height = "110px";
        node.before(spacer);
      }, regular[1]!.text);
      await wait(
        "new range found",
        async () => !!(await surface(margin))?.placed?.["mark:seed-1"],
        3000,
      );
    }
    const observed = await surface(margin);
    const expected = name === "long" ? 300 : regular.length;
    const measured = await page.evaluate(
      ({ id, expected }) => {
        const first = document.querySelector("#p0")!.getBoundingClientRect();
        const host = document.getElementById("marginalia-reading-margin")!;
        const highlight = CSS.highlights.get(`marginalia-${id}`);
        const ranges = Array.from(highlight ?? []) as Range[];
        const errors = ranges.flatMap((range, index) => {
          const node = range.startContainer.parentElement?.closest("p");
          const expectedId = expected === 300 || index <= 9 ? index : index + 1;
          if (node?.id !== `p${expectedId}`) return [index];
          if (expected === 300)
            return range.toString() === node.textContent ? [] : [index];
          if (index === 0)
            return range.toString().endsWith("leave out.") ? [] : [index];
          if (index === 9)
            return range.endContainer.parentElement?.id === "p10"
              ? []
              : [index];
          if (index === 10)
            return range.toString() === "words repeat here" &&
              range.startOffset > 20
              ? []
              : [index];
          return range.toString() === node.textContent ? [] : [index];
        });
        const range = document.createRange();
        range.selectNodeContents(document.querySelector("#p1")!);
        const line = range.getClientRects()[0]!;
        const selectable =
          document.elementFromPoint(line.left + 10, line.top + 4)?.id === "p1";
        const gap =
          document.elementFromPoint(first.right + 40, line.top + 6) !== host;
        return {
          count: ranges.length,
          errors,
          selectable,
          gap,
          shift: window.shift,
          width: document.documentElement.scrollWidth,
          right: first.right,
          top: first.top,
        };
      },
      { id, expected },
    );
    const frame = await margin.frameElement();
    const frameBox = await frame?.boundingBox();
    const resting = await frame?.evaluate((node) => {
      const style = getComputedStyle(node);
      return (
        style.visibility === "visible" && style.clipPath.startsWith("path(")
      );
    });
    if (name === "dark") {
      check(
        "dark margin matches the page without a declared scheme",
        (await page.evaluate(
          () => getComputedStyle(document.documentElement).colorScheme,
        )) === "normal" &&
          (await frame?.evaluate(
            (node) => getComputedStyle(node).colorScheme,
          )) === "dark" &&
          (await margin.evaluate(
            () => getComputedStyle(document.documentElement).colorScheme,
          )) === "dark",
      );
    }
    check(
      name +
        " " +
        observed?.surface?.layout +
        " " +
        measured.count +
        "/" +
        expected +
        " anchors; shift " +
        activationShift +
        "; errors " +
        measured.errors.join(","),
      observed?.surface?.layout === (config.gutter ? "gutter" : "popover") &&
        resting === config.gutter &&
        measured.count === expected &&
        !measured.errors.length &&
        measured.selectable &&
        measured.gap &&
        before === measured.width &&
        activationShift === 0 &&
        (!config.gutter ||
          (!!frameBox &&
            Math.abs(frameBox.y - measured.top) < 2 &&
            frameBox.x >= measured.right + 23)),
    );
    if (name === "long") {
      const built = await Bun.build({
        entrypoints: [join(import.meta.dir, "../fixtures/measure.ts")],
        target: "browser",
        format: "iife",
        minify: true,
      });
      if (!built.success)
        throw new Error("Could not build the lookup benchmark");
      await page.addScriptTag({ content: await built.outputs[0]!.text() });
      const elapsed = await page.evaluate(
        (anchors) => window.measureLookup(anchors),
        seeded("long").marks.map((mark) => mark.anchor),
      );
      check(
        "300 lookups in " +
          elapsed.ms.toFixed(1) +
          " ms, " +
          observed?.elapsed?.toFixed(1) +
          " ms including frame layout and messages",
        elapsed.ms < 50 && elapsed.count === 300,
      );
    }
    if (name === "blog")
      check(
        "a repeated phrase keeps its place when case differs",
        await page.evaluate(() =>
          [...CSS.highlights.values()].some((marks) =>
            [...marks].some(
              (range) =>
                range instanceof Range &&
                range.toString() === "words repeat here" &&
                range.startOffset ===
                  range.startContainer.textContent?.lastIndexOf(
                    "words repeat here",
                  ),
            ),
          ),
        ),
      );
    if (output) await page.screenshot({ path: join(output, `${name}.png`) });
    if (name === "sidebar") {
      const dot = await page.$(
        'aria/Margin note, line about “Every map begins with a…”[role="button"]',
      );
      await dot?.focus();
      await page.evaluate(async () => {
        const banner = document.createElement("div");
        document.body.append(banner);
        for (let step = 0; step < 40; step++) {
          banner.style.opacity = String((step % 10) / 10);
          await new Promise(requestAnimationFrame);
        }
      });
      check(
        "a dot stays in place while the page animates",
        !!dot && (await dot.evaluate((node) => node.isConnected)),
      );
    }
    if (name === "blog") {
      await page.evaluate(() => window.scrollTo(0, 320));
      const articleTop = await page.$eval(
        "#p0",
        (node) => node.getBoundingClientRect().top,
      );
      const scrolled = await frame?.boundingBox();
      check(
        "the gutter scrolls with the text",
        !!scrolled && articleTop < 0 && Math.abs(scrolled.y - articleTop) < 2,
      );
      await page.evaluate(() => {
        const sidebar = document.createElement("aside");
        sidebar.textContent = "More from this issue";
        document.body.append(sidebar);
      });
      await wait(
        "a late sidebar to move notes out of the gutter",
        async () => (await surface(margin))?.surface?.layout === "popover",
        3000,
      );
      check(
        "a late sidebar leaves the article in place",
        (await page.$eval(
          "#p0",
          (node) => node.getBoundingClientRect().top,
        )) === articleTop,
      );
    }
  }
}

async function markPoint(page: Page, id: string, color = "yellow") {
  return page.evaluate(
    ({ id, color }) => {
      const range = Array.from(
        CSS.highlights.get(
          `marginalia-${id}${color === "yellow" ? "" : `-${color}`}`,
        ) ?? [],
      )[0];
      const rect = range instanceof Range ? range.getClientRects()[0] : null;
      return rect ? { x: rect.left + 6, y: rect.top + 5 } : null;
    },
    { id, color },
  );
}

async function hostileFrame(page: Page, id: string, key: string) {
  const url = `chrome-extension://${id}/reading.html#view=margin&key=${key}`;
  await page.evaluate((url) => {
    const frame = document.createElement("iframe");
    frame.src = url;
    document.body.append(frame);
  }, url);
  const frame = await page.waitForFrame((frame) => frame.url() === url, {
    timeout: 4000,
  });
  return frame.evaluate(async (key) => {
    const reply = await chrome.runtime.sendMessage({
      type: "readingSession",
      key,
    });
    return reply?.ok === false && !reply.session;
  }, key);
}

export async function readingChecks(
  test: Test,
  driver: {
    marks: Map<string, SavedHighlight>;
    delay: (milliseconds: number, fail?: boolean) => void;
    token: string;
    upgrade: (signedIn: boolean) => void;
    revoked: () => boolean;
    settings: string;
  },
) {
  const { page, articles, worker, id, check, wait, activate, select, click } =
    test;
  const { marks, delay } = driver;
  await page.setViewport({ width: 1024, height: 768 });
  await page.goto(`${articles}/reading`);
  await page.emulateMediaFeatures([
    { name: "prefers-color-scheme", value: "dark" },
  ]);
  await page.evaluate(() => {
    window.publisherEvents = [];
    window.addEventListener("message", (event) =>
      window.publisherEvents?.push(JSON.stringify(event.data)),
    );
    document.body.style.backgroundColor = "white";
  });
  await select(1);
  await Bun.sleep(180);
  check(
    "unsaved articles have no tools",
    await page.evaluate(() => !document.querySelector("[id^=marginalia-]")),
  );
  await page.evaluate(() => getSelection()?.removeAllRanges());
  await activate();
  const margin = await readingFrame(page, id, "margin");
  await wait(
    "margin handshake",
    async () => !!(await surface(margin))?.surface,
  );
  check(
    "only the margin loads on activation",
    !page.frames().some((frame) => frame.url().includes("view=panel")),
  );
  check(
    "white paper under a dark system theme",
    (await surface(margin))?.surface?.theme === "light" &&
      (await page.evaluate(
        () =>
          !document
            .getElementById("marginalia-capture-card")
            ?.shadowRoot?.querySelector(".dark"),
      )),
  );
  await page.evaluate(() => {
    document.body.style.backgroundColor = "#181818";
    document.body.style.color = "#eee";
  });
  await page.emulateMediaFeatures([
    { name: "prefers-color-scheme", value: "light" },
  ]);
  await wait(
    "theme change",
    async () => (await surface(margin))?.surface?.theme === "dark",
  );
  check(
    "dark paper under a light system theme",
    await page.evaluate(
      () =>
        !!document
          .getElementById("marginalia-capture-card")
          ?.shadowRoot?.querySelector(".dark"),
    ),
  );
  await page.keyboard.press("Escape");
  await page.mouse.click(1010, 384);
  const panel = await readingFrame(page, id, "panel");
  const box = await panel.frameElement();
  const desktop = await box?.boundingBox();
  check(
    "the panel sits on the right without resizing the page",
    desktop?.width === 380 &&
      desktop.height === 768 &&
      desktop.x === 644 &&
      (await page.evaluate(
        () => document.documentElement.clientWidth === 1024,
      )),
  );
  await wait("private summary", () =>
    panel.evaluate(
      (text) => document.body.innerText.includes(text),
      privateText,
    ),
  );
  check(
    "the page cannot read private words or the token",
    await page.evaluate(
      (words) => {
        const data = [
          document.documentElement.outerHTML,
          JSON.stringify(window.publisherEvents),
        ];
        for (const key of Object.getOwnPropertyNames(window)) {
          const value = Object.getOwnPropertyDescriptor(window, key)?.value;
          if (typeof value === "string") data.push(value);
          if (value && Object.getPrototypeOf(value) === Object.prototype) {
            try {
              data.push(JSON.stringify(value));
            } catch {}
          }
        }
        return words.every((word) => !data.join("").includes(word));
      },
      [privateText, driver.token],
    ),
  );
  const key = new URLSearchParams(panel.url().split("#")[1]).get("key");
  check(
    "the frame cannot reuse its key",
    await panel.evaluate(async (key) => {
      const reply = await chrome.runtime.sendMessage({
        type: "readingSession",
        key,
      });
      return reply?.ok === false && !reply.session;
    }, key),
  );
  if (test.shots)
    await page.screenshot({ path: join(test.shots, "panel.png") });
  await page.setViewport({ width: 390, height: 844 });
  await wait(
    "phone sheet",
    async () => (await box?.boundingBox())?.width === 390,
  );
  const phone = await box?.boundingBox();
  check(
    "the phone panel is a bottom sheet",
    !!phone && phone.y > 0 && phone.y + phone.height === 844,
  );
  if (test.shots)
    await page.screenshot({ path: join(test.shots, "phone-panel.png") });
  await page.setViewport({ width: 1024, height: 768 });
  await wait(
    "restored panel",
    async () => (await box?.boundingBox())?.width === 380,
  );
  await page.evaluate(() => document.body.focus());
  const close = await panel.$('button[aria-label*="Close"]');
  if (!close) throw new Error("Panel has no close button");
  await close.focus();
  await page.keyboard.press("Enter");
  await wait(
    "the panel to close",
    async () =>
      (await box?.evaluate(
        (node) => getComputedStyle(node).visibility === "hidden",
      )) ?? false,
  );
  await page.evaluate(
    () =>
      new Promise((done) =>
        requestAnimationFrame(() => requestAnimationFrame(done)),
      ),
  );
  await page.mouse.click(4, 4);
  await page.mouse.move(1010, 384);
  await page.mouse.down();
  await page.mouse.move(1010, 264, { steps: 5 });
  await page.mouse.up();
  const position = () =>
    worker.evaluate(
      async () => (await chrome.storage.local.get("position")).position,
    );
  await wait(
    "remembered tab position",
    async () => typeof (await position()) === "number",
  );
  check(
    "dragging the edge tab stores its height",
    Math.abs(Number(await position()) - 1 / 3) < 0.01,
  );
  check(
    "a publisher iframe gets no session",
    await hostileFrame(page, id, "0".repeat(32)),
  );
  const text = await select(2);
  await wait("selection toolbar", () =>
    page.evaluate(() => !!document.getElementById("marginalia-reading-tools")),
  );
  const controls = await worker.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((tab) => tab.url === url);
    const [observed] = await chrome.scripting.executeScript({
      target: { tabId: tab!.id! },
      func: () => {
        const host = document.getElementById("marginalia-reading-tools")!;
        const root = chrome.dom.openOrClosedShadowRoot(host)!;
        const box = host.getBoundingClientRect();
        const selection = getSelection()!.getRangeAt(0).getBoundingClientRect();
        return {
          count: root.querySelectorAll("button").length,
          clear: box.bottom < selection.top || box.top > selection.bottom,
          dark: !!root.querySelector(".dark"),
        };
      },
    });
    return observed?.result;
  }, page.url());
  check(
    "six controls clear the selected lines and follow the paper",
    controls?.count === 6 && controls.clear && controls.dark,
  );
  await click("Define");
  await wait(
    "Define reaches the margin",
    async () => (await surface(margin))?.start?.action === "define",
  );
  const live = (await surface(margin))?.start?.live;
  check(
    "the frame receives the passage, sentence and position",
    live?.passage.text === text &&
      live.sentence === text &&
      Number.isFinite(live.top),
  );
  await page.evaluate((id) => {
    window.clickTime = window.paintTime = 0;
    document.addEventListener(
      "click",
      (event) => {
        if (
          !(event.target instanceof Element) ||
          event.target.id !== "marginalia-reading-tools"
        )
          return;
        window.clickTime = performance.now();
        requestAnimationFrame(() => {
          if (CSS.highlights.get(`marginalia-${id}`)?.size)
            window.paintTime = performance.now();
        });
      },
      true,
    );
  }, id);
  delay(650, true);
  await select(4);
  await click("Highlight");
  await wait(
    "optimistic paint",
    async () =>
      (await page.evaluate(() => window.paintTime > 0)) &&
      !!(await markPoint(page, id)),
    1000,
  );
  const time = await page.evaluate(() => window.paintTime - window.clickTime);
  check(
    `mark before server response in ${time.toFixed(1)} ms`,
    time >= 0 && time < 50 && marks.size === 0,
  );
  await wait("rollback", async () => !(await markPoint(page, id)));
  check("a refused mark disappears", marks.size === 0);
  delay(0);
  await click("Try again");
  await wait(
    "saved retry",
    async () => marks.size === 1 && !!(await markPoint(page, id)),
  );
  await wait("the mark to reach the frame", async () =>
    Object.keys((await surface(margin))?.placed ?? {}).some((key) =>
      key.startsWith("mark:"),
    ),
  );
  await page.keyboard.press("Escape");
  const point = await markPoint(page, id);
  if (!point) throw new Error("The saved mark is missing");
  await page.mouse.click(point.x, point.y);
  await click("Green");
  await wait(
    "mark recolour",
    async () =>
      !!(await markPoint(page, id, "green")) &&
      [...marks.values()][0]?.color === "green",
    3000,
  );
  check(
    "recolour changes the same mark",
    marks.size === 1 && !(await markPoint(page, id)),
  );
  await page.mouse.click(point.x, point.y);
  await click("Remove");
  await wait("removed mark", async () => !(await markPoint(page, id, "green")));
  await click("Undo");
  await wait(
    "restored mark",
    async () => !!(await markPoint(page, id, "green")),
  );
  check("Undo keeps the original mark", marks.size === 1);
  const unused = await worker.evaluate(async (url) => {
    const tab = (await chrome.tabs.query({})).find((tab) => tab.url === url);
    const [result] = await chrome.scripting.executeScript({
      target: { tabId: tab!.id! },
      func: async () =>
        (
          await chrome.runtime.sendMessage({
            type: "readingFrame",
            view: "margin",
          })
        ).key as string,
    });
    return result?.result;
  }, page.url());
  if (!unused) throw new Error("Could not issue a frame key");
  await page.evaluate(() => {
    history.pushState({}, "", "#/article-2");
    document.querySelector("main")!.textContent = "A different article.";
  });
  await wait("hash navigation", () =>
    page.evaluate(() => !document.getElementById("marginalia-reading-margin")),
  );
  check(
    "hash route replacement clears marks and denies unused keys",
    !(await markPoint(page, id, "green")) &&
      (await hostileFrame(page, id, unused)),
  );
  await page.goto(`${articles}/no-frame`);
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      const margin = document.getElementById("marginalia-reading-margin");
      if (!margin) return;
      margin.remove();
      observer.disconnect();
    });
    observer.observe(document.documentElement, { childList: true });
  });
  await activate();
  const toolbar = () =>
    page.evaluate(() => !!document.getElementById("marginalia-reading-tools"));
  await select(1);
  await wait("toolbar before a blocked frame", toolbar);
  await page.keyboard.press("e");
  await wait(
    "blocked frame fallback",
    () =>
      page.evaluate(
        () =>
          document
            .getElementById("marginalia-capture-card")
            ?.shadowRoot?.textContent?.includes("Open in Lyrid") ?? false,
      ),
    7000,
  );
  check("a frame that misses ready offers Open in Lyrid", !(await toolbar()));
  await page.keyboard.press("Escape");
  await select(2);
  await wait("toolbar without a frame", toolbar);
  await page.keyboard.press("h");
  await wait(
    "highlight without a frame",
    async () => marks.size === 2 && !!(await markPoint(page, id)),
  );
  check(
    "H still highlights when the reading frame is blocked",
    marks.size === 2,
  );
  await page.keyboard.press("Escape");
  const second = await markPoint(page, id);
  if (!second) throw new Error("Missing highlight on the blocked page");
  await page.mouse.click(second.x, second.y);
  const removing = Date.now();
  await click("Remove");
  await wait("optimistic removal", async () => !(await markPoint(page, id)));
  check("removal leaves the server copy during Undo", marks.size === 2);
  await wait("removal after Undo", async () => marks.size === 1, 9000);
  check(
    "removal commits after six seconds",
    Date.now() - removing >= 6000 && !(await markPoint(page, id)),
  );
  await select(3);
  await click("More");
  await click("Underline");
  await click("Forest");
  await wait(
    "a green underline",
    async () => !!(await markPoint(page, id, "forest")) && marks.size === 2,
  );
  check(
    "More saves the selected pen colour",
    [...marks.values()].some(
      (mark) => mark.color === "forest" && mark.kind === "underline",
    ),
  );
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    const input = document.createElement("input");
    document.body.prepend(input);
    input.focus();
  });
  await page.keyboard.type("hndeas");
  check(
    "page fields keep their keys",
    await page.evaluate(
      () => document.querySelector("input")?.value === "hndeas",
    ),
  );
  driver.upgrade(false);
  await page.goto(`${articles}/upgrade`);
  await activate();
  const old = await readingFrame(page, id, "margin");
  await wait("access challenge", () =>
    old.evaluate(() =>
      /needs_access|permission/.test(document.body.textContent ?? ""),
    ),
  );
  const refused = await old.evaluate(() =>
    chrome.runtime.sendMessage({ type: "restoreReadingAccess" }),
  );
  check(
    "signed out readers keep the working token",
    !refused.ok &&
      refused.accountUrl?.endsWith("/account") &&
      !driver.revoked() &&
      (await worker.evaluate(
        async (expected) =>
          (
            (
              await chrome.storage.local.get("outbox")
            ).outbox as { config: { token: string } }
          ).config.token === expected,
        driver.token,
      )),
  );
  await page.keyboard.press("Escape");
  await page.mouse.click(1010, 264);
  const secondChallenge = await readingFrame(page, id, "panel");
  await wait("permission in the second view", () =>
    secondChallenge.evaluate(() =>
      /needs_access|permission/.test(document.body.textContent ?? ""),
    ),
  );
  driver.upgrade(true);
  const upgraded = await old.evaluate(async () => {
    const restored = await chrome.runtime.sendMessage({
      type: "restoreReadingAccess",
    });
    if (!restored.ok) return false;
    const key = new URLSearchParams(location.hash.slice(1)).get("key");
    const session = await chrome.runtime.sendMessage({
      type: "readingSession",
      key,
    });
    const second = await chrome.runtime.sendMessage({
      type: "readingSession",
      key,
    });
    return (
      session.ok &&
      Number.isInteger(session.session.tabId) &&
      session.session.token === "mrg_UpgradedFixture" &&
      !second.ok
    );
  });
  check(
    "a signed-in reader replaces the old token once and revokes it",
    upgraded && driver.revoked(),
  );
  check(
    "the other view can resume on the same connection",
    await secondChallenge.evaluate(async () => {
      const reply = await chrome.runtime.sendMessage({
        type: "restoreReadingAccess",
      });
      const key = new URLSearchParams(location.hash.slice(1)).get("key");
      const session = await chrome.runtime.sendMessage({
        type: "readingSession",
        key,
      });
      return reply?.ok && session?.session?.token === "mrg_UpgradedFixture";
    }),
  );
  await page.goto(driver.settings);
  const disconnected = await page.evaluate(() =>
    chrome.runtime.sendMessage({ type: "disconnect" }),
  );
  check(
    "disconnect clears the token",
    disconnected.ok &&
      (await page.evaluate(
        async () =>
          !(
            (
              await chrome.storage.local.get("outbox")
            ).outbox as { config: unknown }
          ).config,
      )),
  );
}
