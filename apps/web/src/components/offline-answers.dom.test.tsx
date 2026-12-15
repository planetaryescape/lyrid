// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ANSWER_FILE,
  ANSWER_PATH,
  ANSWER_SIZE,
  type AnswerMessage,
  type AnswerRequest,
} from "@/lib/answer-files";
import {
  answerWithDownload,
  checkStorage,
  offlineStatus,
} from "@/lib/offline-answers";
import { OfflineAnswers } from "./offline-answers";

let node: HTMLDivElement;
let root: Root;
let disk: { size: number; lastModified: number } | null;
let runtime: boolean;
let worker: MockWorker;

type WorkerMessage = AnswerMessage | { cancelled: true };
type WorkerRequest = AnswerRequest | { kind: "cancel" };

class MockWorker {
  terminate = vi.fn();
  onmessage: ((event: { data: WorkerMessage }) => void) | null = null;
  postMessage = vi.fn<(_: WorkerRequest) => void>();
  constructor(readonly url: string) {
    worker = this;
  }
  send(data: WorkerMessage) {
    this.onmessage?.({ data });
  }
}
const removeEntry = vi.fn(async (_name: string) => {
  disk = null;
});

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("Worker", MockWorker);
  vi.stubGlobal("navigator", {
    gpu: {},
    locks: {
      request: async <T,>(
        name: string,
        _options: LockOptions,
        action: (lock: Lock) => Promise<T>,
      ) => {
        return action({ name, mode: "exclusive" });
      },
    },
    storage: {
      getDirectory: async () => ({
        getFileHandle: async (name: string) => {
          if (name !== ANSWER_FILE || !disk)
            throw new DOMException("No file", "NotFoundError");
          return { getFile: async () => disk };
        },
        removeEntry,
      }),
    },
    serviceWorker: { controller: {} },
  });
  vi.stubGlobal("caches", {
    open: async () => ({
      keys: async () => {
        const base = `https://reader.example${ANSWER_PATH}/`;
        const variant =
          "litertlm_wasm_" +
          ("Suspending" in WebAssembly ? "" : "asyncify_") +
          "internal";
        return [
          "worker.js",
          `${variant}.js`,
          ...(runtime ? [`${variant}.wasm`] : []),
        ].map((file) => ({ url: base + file }));
      },
    }),
  });
  disk = null;
  runtime = true;
  removeEntry.mockClear();
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  node = document.createElement("div");
  document.body.append(node);
  root = createRoot(node);
  await act(async () => root.render(<OfflineAnswers />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  node.remove();
  vi.unstubAllGlobals();
});
async function click(text: string) {
  const target = [...node.querySelectorAll("button")].find(
    (b) => b.textContent === text,
  );
  if (!target) throw new Error(`Missing button ${text}`);
  await act(async () => target.click());
}

it("downloads only on request, tests the runtime, detects eviction and confirms removal", async () => {
  expect(node.textContent).toContain("2.4 GB");
  expect(node.textContent).toContain("Hugging Face");
  expect(offlineStatus().kind).toBe("missing");
  await click("Download · 2.4 GB");
  expect(worker.url).toBe(`${ANSWER_PATH}/worker.js`);
  expect(worker.postMessage).toHaveBeenCalledWith({ kind: "install" });
  await act(async () => worker.send({ progress: 37 }));
  expect(node.textContent).toContain("37%");
  disk = { size: ANSWER_SIZE, lastModified: 3 };
  await act(async () => worker.send({ progress: 100 }));
  expect(node.textContent).toContain("sample question");
  await act(async () => worker.send({ result: "dawn" }));
  expect(node.textContent).toContain("Ready offline");
  runtime = false;
  await act(checkStorage);
  expect(offlineStatus().kind).toBe("saved");
  await click("Check offline answers");
  expect(worker.postMessage).toHaveBeenLastCalledWith({ kind: "check" });
  await act(async () => worker.send({ result: "dawn" }));
  expect(offlineStatus().kind).toBe("failed");
  await click("Remove");
  await click("Keep");
  expect(removeEntry).not.toHaveBeenCalled();
  await click("Remove");
  await click("Remove");
  expect(removeEntry).toHaveBeenCalledWith(ANSWER_FILE);
  expect(offlineStatus().kind).toBe("missing");
  expect(node.textContent).toContain("Download · 2.4 GB");
});

it("keeps progress on stop via cooperative cancel and excludes a partial file from reading", async () => {
  await click("Download · 2.4 GB");
  disk = { size: ANSWER_SIZE / 2, lastModified: 1 };
  worker.postMessage.mockImplementation((req) => {
    if (req.kind === "cancel") {
      queueMicrotask(() => worker.send({ cancelled: true }));
    }
  });
  await click("Stop");
  expect(worker.postMessage).toHaveBeenCalledWith({ kind: "cancel" });
  expect(worker.terminate).not.toHaveBeenCalled();
  expect(node.textContent).toContain("paused · 50%");
  const question = { instructions: "Explain", input: "The lake" };
  expect(
    await answerWithDownload(question, new AbortController().signal),
  ).toBeNull();
  await click("Resume download");
  await act(async () => worker.send({ failure: "download" }));
  expect(node.querySelector("[role=alert]")?.textContent).toContain(
    "connection",
  );
  expect(node.textContent).toContain("Resume download");
});

it("falls back to worker.terminate when cooperative cancel times out", async () => {
  vi.useFakeTimers();
  try {
    await click("Download · 2.4 GB");
    disk = { size: ANSWER_SIZE / 2, lastModified: 1 };
    const stopButton = [...node.querySelectorAll("button")].find(
      (b) => b.textContent === "Stop",
    );
    await act(async () => {
      stopButton?.click();
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(worker.postMessage).toHaveBeenCalledWith({ kind: "cancel" });
    expect(worker.terminate).toHaveBeenCalled();
    expect(node.textContent).toContain("paused · 50%");
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a verified download available after a question exceeds its limit", async () => {
  disk = { size: ANSWER_SIZE, lastModified: 6 };
  await act(checkStorage);
  await click("Check offline answers");
  await act(async () => worker.send({ result: "dawn" }));
  const ask = () =>
    answerWithDownload(
      { instructions: "Explain", input: "The ferry." },
      new AbortController().signal,
    );
  const failed = ask();
  await vi.waitFor(() =>
    expect(worker.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "answer" }),
    ),
  );
  await act(async () => {
    worker.send({ failure: "question" });
    await expect(failed).rejects.toThrow("question");
  });
  expect(offlineStatus().kind).toBe("ready");
  const old = worker;
  const next = ask();
  await vi.waitFor(() => expect(worker).not.toBe(old));
  worker.send({ result: "Noon" });
  await expect(next).resolves.toBe("Noon");
});

it("cancels a question and does not deliver a late answer", async () => {
  disk = { size: ANSWER_SIZE, lastModified: 5 };
  await act(checkStorage);
  await click("Check offline answers");
  await act(async () => worker.send({ result: "dawn" }));
  const controller = new AbortController();
  const active = answerWithDownload(
    { instructions: "Explain", input: "The ferry." },
    controller.signal,
  );
  await vi.waitFor(() =>
    expect(worker.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "answer" }),
    ),
  );
  controller.abort();
  worker.send({ result: "Late" });
  await expect(active).rejects.toMatchObject({ name: "AbortError" });
  expect(worker.terminate).toHaveBeenCalledOnce();
});
