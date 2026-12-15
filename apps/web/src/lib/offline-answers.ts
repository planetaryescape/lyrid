import {
  ANSWER_FILE,
  ANSWER_PATH,
  ANSWER_SIZE,
  type AnswerMessage,
  type AnswerRequest,
  hasRuntime,
  type Question,
  storedFile,
  storedModel,
} from "./answer-files";

const lockName = "marginalia.offline-answers";
const CANCEL_TIMEOUT_MS = 1500;
let current: Worker | undefined;
let idle: ReturnType<typeof setTimeout> | undefined;

type WorkerMessage = AnswerMessage | { cancelled: true };

export function supportsOfflineAnswers() {
  return (
    !!globalThis.navigator &&
    "gpu" in navigator &&
    !!navigator.gpu &&
    !!navigator.storage?.getDirectory &&
    !!navigator.locks &&
    !!globalThis.Worker
  );
}

function release() {
  clearTimeout(idle);
  current?.terminate();
  current = undefined;
}

function cancelCooperatively(worker: Worker): Promise<void> {
  return new Promise((resolve) => {
    const finish = (terminate: boolean) => {
      clearTimeout(timer);
      worker.onmessage = worker.onmessageerror = worker.onerror = null;
      if (terminate) {
        if (current === worker) release();
        else worker.terminate();
      } else if (current === worker) {
        idle = setTimeout(release, 90_000);
      }
      resolve();
    };
    const timer = setTimeout(() => finish(true), CANCEL_TIMEOUT_MS);
    worker.onerror = worker.onmessageerror = () => finish(true);
    worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
      if (
        data &&
        typeof data === "object" &&
        ("cancelled" in data || "failure" in data || "result" in data)
      ) {
        finish(false);
      }
    };
    try {
      worker.postMessage({ kind: "cancel" });
    } catch {
      finish(true);
    }
  });
}

function run(
  request: AnswerRequest,
  signal: AbortSignal,
  update?: (value: number) => void,
) {
  return navigator.locks.request(lockName, { signal }, async () => {
    signal.throwIfAborted();
    clearTimeout(idle);
    if (request.kind !== "answer") release();
    const worker = current ?? new Worker(`${ANSWER_PATH}/worker.js`);
    current = worker;
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const stop = () => reject(signal.reason);
    const timeout = () => reject(new Error("timeout"));
    let timer = setTimeout(timeout, 120_000);
    try {
      worker.onerror = worker.onmessageerror = () =>
        reject(new Error("runtime"));
      worker.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
        if ("progress" in data) {
          clearTimeout(timer);
          timer = setTimeout(timeout, 120_000);
          update?.(data.progress);
        } else if ("cancelled" in data)
          reject(signal.reason ?? new Error("cancelled"));
        else if ("failure" in data) reject(new Error(data.failure));
        else resolve(data.result);
      };
      signal.addEventListener("abort", stop, { once: true });
      worker.postMessage(request);
      const value = await promise;
      idle = setTimeout(release, 90_000);
      return value;
    } catch (error) {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (signal.aborted && request.kind === "install") {
        await cancelCooperatively(worker);
      } else {
        release();
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      worker.onmessage = worker.onmessageerror = worker.onerror = null;
    }
  });
}

export async function answerWithDownload(
  prompt: Question,
  signal: AbortSignal,
) {
  if (!supportsOfflineAnswers()) return null;
  signal.throwIfAborted();
  const file = await storedModel();
  if (!file || !verified(file)) return null;
  try {
    return await run({ kind: "answer", ...prompt }, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof Error && error.message === "question"))
      remember(null);
    await checkStorage();
    throw error;
  }
}

export type OfflineStatus =
  | {
      kind:
        | "checking"
        | "unavailable"
        | "missing"
        | "saved"
        | "ready"
        | "removing";
    }
  | { kind: "installing"; percent: number }
  | { kind: "partial"; bytes: number }
  | { kind: "failed"; why: string; bytes: number };

const verificationKey = `marginalia.checked.${ANSWER_PATH}`;
function verified(file: File) {
  try {
    return localStorage.getItem(verificationKey) === String(file.lastModified);
  } catch {
    return false;
  }
}
function remember(file: File | null) {
  try {
    if (file) localStorage.setItem(verificationKey, String(file.lastModified));
    else localStorage.removeItem(verificationKey);
  } catch {
    return;
  }
}

const initial: OfflineStatus = { kind: "checking" };
let status: OfflineStatus = initial;
let install: AbortController | undefined;
let revision = 0;
const listeners = new Set<() => void>();

export function offlineStatus() {
  return status;
}
export function initialStatus() {
  return initial;
}

function set(next: OfflineStatus) {
  status = next;
  for (const notify of listeners) notify();
}

export function onOfflineChange(callback: () => void) {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

async function storageStatus(): Promise<OfflineStatus> {
  const file = await storedFile();
  if (!supportsOfflineAnswers())
    return file?.size
      ? { kind: "failed", why: "unavailable", bytes: file.size }
      : { kind: "unavailable" };
  if (!file?.size) return { kind: "missing" };
  if (file.size < ANSWER_SIZE) return { kind: "partial", bytes: file.size };
  if (file.size > ANSWER_SIZE)
    return { kind: "failed", why: "verification", bytes: file.size };
  return {
    kind:
      verified(file) &&
      navigator.serviceWorker?.controller &&
      (await hasRuntime())
        ? "ready"
        : "saved",
  };
}

export async function checkStorage() {
  if (install || status.kind === "removing") return;
  const id = ++revision;
  try {
    if (!navigator.storage?.getDirectory) return set({ kind: "unavailable" });
    const next = await storageStatus();
    if (id === revision) set(next);
  } catch {
    if (id === revision) set({ kind: "failed", why: "storage", bytes: 0 });
  }
}

export async function prepareAnswers(kind: "install" | "check") {
  if (install || status.kind === "removing") return;
  ++revision;
  const controller = new AbortController();
  install = controller;
  const resume =
    "bytes" in status && status.bytes < ANSWER_SIZE
      ? Math.floor((status.bytes * 100) / ANSWER_SIZE)
      : 0;
  set({ kind: "installing", percent: kind === "check" ? 100 : resume });
  try {
    if (!supportsOfflineAnswers() || !navigator.serviceWorker?.controller)
      throw new Error("unavailable");
    if (kind === "install")
      void navigator.storage.persist?.().catch(() => false);
    await run({ kind }, controller.signal, (percent) =>
      set({ kind: "installing", percent }),
    );
    const file = await storedModel();
    if (!file || !(await hasRuntime())) throw new Error("storage");
    controller.signal.throwIfAborted();
    remember(file);
    if (!verified(file)) throw new Error("storage");
    set({ kind: "ready" });
  } catch (e) {
    if (controller.signal.aborted) {
      set(
        await storageStatus().catch(
          () => ({ kind: "failed", why: "storage", bytes: 0 }) as const,
        ),
      );
    } else {
      remember(null);
      const file = await storedFile().catch(() => null);
      set({
        kind: "failed",
        why: e instanceof Error ? e.message : "runtime",
        bytes: file?.size ?? 0,
      });
    }
  } finally {
    install = undefined;
  }
}

export function stopPreparing() {
  install?.abort();
}

export async function removeAnswers() {
  if (install || status.kind === "removing") return;
  ++revision;
  set({ kind: "removing" });
  try {
    await navigator.locks.request(
      lockName,
      { ifAvailable: true },
      async (lock) => {
        if (!lock) throw new Error("busy");
        release();
        const folder = await navigator.storage.getDirectory();
        await folder.removeEntry(ANSWER_FILE);
        remember(null);
      },
    );
    set({ kind: "missing" });
  } catch (e) {
    if (e instanceof Error && e.name === "NotFoundError")
      set({ kind: "missing" });
    else set({ kind: "failed", why: "remove", bytes: ANSWER_SIZE });
  }
}
