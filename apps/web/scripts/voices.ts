import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type LocalVoice, PHONON_PATH } from "../src/lib/local-voices";

const root = fileURLToPath(new URL(`../public${PHONON_PATH}`, import.meta.url));
const engine = dirname(fileURLToPath(import.meta.resolve("phonon-tts")));
const model =
  "https://huggingface.co/gradium/phonon-31m-en/resolve/92741c5b07d085ff840e26fea8ce43110b87852f";
const voices =
  "https://huggingface.co/gradium/phonon-voices/resolve/a0637bef1714e5a42545a52932fedd71ed9ed522/voices";
const files = {
  Maeve: [
    "6PWnV0Nq4wu7RVBT",
    "56494ee67d533ad227ff0dfd0b1c13ff5aa91f1ad6e596e66c2986ba3005e844",
  ],
  Hugh: [
    "YyKcxPG7iIgS3jsK",
    "3169d74b47a54d1eb15e4c243f56393abe9fe90c7e1c308ecf96ee67618b152a",
  ],
  Zoey: [
    "NbpkqMVS3CJeq2j8",
    "97c7f8c253413574406ab80dd23f49c3ebb2517163b00a9bf86b9c4cf43e7e23",
  ],
  Miles: [
    "d9XCyhjo4JhkHF1d",
    "eab20e4f159b48cfbc01b1885804e24f681f80e7a64f909182763a4e3361bee8",
  ],
} satisfies Record<LocalVoice, [string, string]>;

function digest(data: Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}

async function install(
  file: string,
  expected: string,
  url = `${model}/${file}`,
) {
  const path = join(root, file);
  const previous = await readFile(path).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    },
  );
  if (previous && digest(previous) === expected) return;
  const response = await fetch(url, { signal: AbortSignal.timeout(180000) });
  if (!response.ok)
    throw new Error(`Cannot fetch ${file} (HTTP ${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (digest(bytes) !== expected)
    throw new Error(`Invalid checksum for ${file}`);
  const temp = `${path}.${process.pid}.partial`;
  await writeFile(temp, bytes);
  await rename(temp, path);
}

await mkdir(root, { recursive: true });
await cp(engine, root, {
  recursive: true,
  filter: (path) =>
    !path.endsWith(".ts") &&
    !path.endsWith(".map") &&
    !["README.md", "package.json", "wasm-threads"].includes(basename(path)),
});
await install(
  "config.json",
  "b5d0f88353638370d94035b7d73d7d6577c0554d78f8d7ecfd40490aae39ae85",
);
await install(
  "tokenizer.json",
  "691a00068fa7b989f2f3e5ae5daa2d1a5bb319f2d5360deafcfb19a8bb6e7936",
);
await install(
  "model.q8.gguf",
  "a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae",
);
for (const [name, [id, hash]] of Object.entries(files)) {
  await install(`${name}.safetensors`, hash, `${voices}/${id}.safetensors`);
}
