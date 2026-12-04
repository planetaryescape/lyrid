import { copyFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";

await mkdir(`${import.meta.dir}/dist`, { recursive: true });
const result = await Bun.build({
  entrypoints: ["src/background.ts", "src/popup.ts", "src/extract.ts"],
  outdir: "dist",
  target: "browser",
  format: "iife",
  minify: true,
});
if (!result.success) throw new Error("Extension bundle failed");
for (const name of ["manifest.json", "popup.html", "popup.css"]) {
  await copyFile(
    `${import.meta.dir}/${name}`,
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
]) {
  const directory = dirname(
    Bun.resolveSync(`${dependency.package}/package.json`, import.meta.dir),
  );
  await copyFile(
    `${directory}/${dependency.license}`,
    `${import.meta.dir}/dist/LICENSE-${dependency.name}.txt`,
  );
}
