import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  ANSWER_FILE,
  ANSWER_HASH,
  ANSWER_SIZE,
  ANSWER_SOURCE,
} from "./answer-files";

type DownloadFile = {
  getSize(): number;
  read(data: Uint8Array, options: { at: number }): number;
  write(data: Uint8Array, options: { at: number }): number;
  truncate(length: number): void;
  flush(): void;
  close(): void;
};

const model = { size: ANSWER_SIZE, digest: ANSWER_HASH, url: ANSWER_SOURCE };

export async function downloadModel(
  file: DownloadFile,
  progress: (percent: number) => void,
  source = model,
  signal?: AbortSignal,
) {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  try {
    controller.signal.throwIfAborted();
    const { size, digest, url } = source;
    let offset = file.getSize();
    if (offset > size) {
      file.truncate(0);
      offset = 0;
    }
    const { quota, usage } = await navigator.storage.estimate();
    if (
      quota !== undefined &&
      usage !== undefined &&
      quota - usage < size - offset + 45_000_000
    )
      throw new Error("storage");
    let percent = Math.floor((offset * 100) / size);
    progress(percent);
    const response = await fetch(url, {
      headers: offset ? { Range: `bytes=${offset}-` } : {},
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.body) throw new Error("download");
    const length = response.headers.get("Content-Length");
    if (
      length !== null &&
      Number(length) !== size - (response.status === 206 ? offset : 0)
    )
      throw new Error("download");
    if (response.status === 200) {
      file.truncate(0);
      offset = 0;
      if (percent) progress(0);
      percent = 0;
    } else if (
      response.status !== 206 ||
      response.headers.get("Content-Range") !==
        `bytes ${offset}-${size - 1}/${size}`
    ) {
      throw new Error("download");
    }
    const hash = sha256.create();
    const buffer = new Uint8Array(Math.min(offset, 1_048_576));
    for (let at = 0; at < offset; ) {
      controller.signal.throwIfAborted();
      const read = file.read(buffer.subarray(0, offset - at), { at });
      if (!read) throw new Error("storage");
      hash.update(buffer.subarray(0, read));
      at += read;
    }
    const reader = response.body.getReader();
    let reported = Date.now();
    while (offset < size) {
      controller.signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) throw new Error("download");
      hash.update(value);
      const end = offset + value.byteLength;
      if (
        end > size ||
        (end === size && bytesToHex(hash.digest()) !== digest)
      ) {
        file.truncate(0);
        throw new Error("verification");
      }
      if (file.write(value, { at: offset }) !== value.byteLength)
        throw new Error("storage");
      offset = end;
      const next = Math.floor((offset * 100) / size);
      if (next !== percent || Date.now() - reported > 10_000) {
        reported = Date.now();
        file.flush();
        progress(next);
        percent = next;
      }
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    controller.abort();
    try {
      file.flush();
    } catch {}
    file.close();
  }
}

export async function saveAnswerFile(
  progress: (percent: number) => void,
  signal?: AbortSignal,
) {
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(ANSWER_FILE, { create: true });
  if (
    !("createSyncAccessHandle" in handle) ||
    typeof handle.createSyncAccessHandle !== "function"
  )
    throw new Error("storage");
  const file: DownloadFile = await handle.createSyncAccessHandle();
  await downloadModel(file, progress, model, signal);
}
