import { readFile, unlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import vinext from "vinext";
import { defineConfig } from "vite";
import { largeAssets, partPaths } from "./worker/large-assets";

export default defineConfig({
  plugins: [
    vinext({ prerender: true }),
    {
      name: "split-cloudflare-assets",
      apply: "build",
      async writeBundle() {
        if (
          this.environment.name !== "client" ||
          process.env.ALCHEMY_CLOUDFLARE_VITE_INJECTED !== "1"
        )
          return;
        const { root, build } = this.environment.config;
        const output = resolve(root, build.outDir);
        for (const [path, count] of largeAssets) {
          const file = join(output, path);
          const bytes = await readFile(file);
          const size = Math.ceil(bytes.length / count);
          if (size > 25 * 1024 * 1024)
            throw new Error(`Too few parts for ${path}`);
          for (const [index, part] of partPaths(path, count).entries()) {
            await writeFile(
              join(output, part),
              bytes.subarray(index * size, (index + 1) * size),
            );
          }
          await unlink(file);
        }
      },
    },
  ],
});
