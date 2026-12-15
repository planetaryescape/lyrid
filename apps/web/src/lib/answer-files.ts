export const ANSWER_PATH = "/offline-answers/0.20.1";
export const ANSWER_FILE = "gemma-4-e2b-d3cfec6a.litertlm";
export const ANSWER_SIZE = 2_340_870_772;
export const ANSWER_HASH =
  "d3cfec6ae2e027a994e51366d44dbf522ec7531a4a35fbbfcd3e9cc9b927afc1";
export const ANSWER_SOURCE =
  "https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/ee5aff3ceb300961612fa38b314dd4ff8dfabea0/gemma-4-E2B-it-gpu.litertlm";

export type Question = { instructions: string; input: string };
export type AnswerRequest =
  | { kind: "install" | "check" }
  | ({ kind: "answer" } & Question);
export type AnswerFailure =
  | "storage"
  | "download"
  | "verification"
  | "runtime"
  | "question"
  | "missing"
  | "timeout"
  | "unavailable";
export type AnswerMessage =
  | { progress: number }
  | { result: string }
  | { failure: AnswerFailure };

export async function storedFile() {
  try {
    const root = await navigator.storage.getDirectory();
    return await (await root.getFileHandle(ANSWER_FILE)).getFile();
  } catch (error) {
    if (error instanceof Error && error.name === "NotFoundError") return null;
    throw error;
  }
}

export async function storedModel() {
  const file = await storedFile();
  return file?.size === ANSWER_SIZE ? file : null;
}

export async function hasRuntime() {
  const assets = await caches.open("marginalia-assets-v2");
  const keys = new Set(
    (await assets.keys()).map((r) => new URL(r.url).pathname),
  );
  const relaxed = WebAssembly.validate(
    Uint8Array.of(
      0,
      97,
      115,
      109,
      1,
      0,
      0,
      0,
      1,
      5,
      1,
      96,
      0,
      1,
      123,
      3,
      2,
      1,
      0,
      10,
      15,
      1,
      13,
      0,
      65,
      1,
      253,
      15,
      65,
      2,
      253,
      15,
      253,
      128,
      2,
      11,
    ),
  );
  const module = `${ANSWER_PATH}/litertlm_wasm_${relaxed ? "" : "compat_"}${"Suspending" in WebAssembly ? "" : "asyncify_"}internal`;
  return (
    keys.has(`${ANSWER_PATH}/worker.js`) &&
    keys.has(`${module}.js`) &&
    keys.has(`${module}.wasm`)
  );
}
