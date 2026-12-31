import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { dirname } from "node:path";

await rm(`${import.meta.dir}/dist`, { recursive: true, force: true });
await mkdir(`${import.meta.dir}/dist`, { recursive: true });
const result = await Bun.build({
  entrypoints: [
    "src/background.ts",
    "src/card.ts",
    "src/extract.ts",
    "src/options.ts",
  ],
  outdir: "dist",
  target: "browser",
  format: "iife",
  minify: true,
});
if (!result.success) throw new Error("Extension bundle failed");
const stub = process.argv.includes("--stub");
const reading = await Bun.build({
  entrypoints: [stub ? "fixtures/stub.ts" : "src/reading/frame/main.tsx"],
  naming: "reading.[ext]",
  define: { "process.env.NODE_ENV": '"production"' },
  outdir: "dist",
  target: "browser",
  format: stub ? "iife" : "esm",
  minify: true,
});
if (!reading.success) throw new Error("Reading bundle failed");
for (const ext of ["html", "css"])
  await copyFile(
    stub ? `fixtures/stub.${ext}` : `reading.${ext}`,
    `dist/reading.${ext}`,
  );
for (const name of ["manifest.json", "options.html", "options.css"]) {
  await copyFile(
    `${import.meta.dir}/${name}`,
    `${import.meta.dir}/dist/${name}`,
  );
}
for (const name of await readdir(`${import.meta.dir}/fonts`)) {
  await copyFile(
    `${import.meta.dir}/fonts/${name}`,
    `${import.meta.dir}/dist/${name}`,
  );
}
for (const name of await readdir(`${import.meta.dir}/icons`)) {
  if (!name.endsWith(".png")) continue;
  await copyFile(
    `${import.meta.dir}/icons/${name}`,
    `${import.meta.dir}/dist/${name}`,
  );
}
for (const name of await readdir(`${import.meta.dir}/licenses`)) {
  await copyFile(
    `${import.meta.dir}/licenses/${name}`,
    `${import.meta.dir}/dist/${name}`,
  );
}
for (const dependency of [
  {
    name: "Readability",
    package: "@mozilla/readability",
    license: "LICENSE.md",
  },
  { name: "Effect", package: "effect", license: "LICENSE" },
  { name: "React", package: "react", license: "LICENSE" },
  { name: "Lucide", package: "lucide-react", license: "LICENSE" },
]) {
  const directory = dirname(
    Bun.resolveSync(`${dependency.package}/package.json`, import.meta.dir),
  );
  await copyFile(
    `${directory}/${dependency.license}`,
    `${import.meta.dir}/dist/LICENSE-${dependency.name}.txt`,
  );
}
