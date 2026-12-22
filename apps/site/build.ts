import { copyFile, cp, rm } from "node:fs/promises";

const outdir = `${import.meta.dir}/dist`;
await rm(outdir, { recursive: true, force: true });
const result = await Bun.build({
  entrypoints: [`${import.meta.dir}/index.html`],
  outdir,
  target: "browser",
  minify: true,
  external: ["*.woff2"],
});
if (!result.success) throw new AggregateError(result.logs, "Site build failed");

const page = Bun.file(`${outdir}/index.html`);
const address = process.env.SITE_URL?.replace(/\/$/, "");
if (address) {
  const html = await page.text();
  const tags = `<link rel="canonical" href="${address}/"><meta property="og:url" content="${address}/"><meta property="og:image" content="${address}/share.png"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta property="og:image:alt" content="A heap of 1,000 sheets of paper. The words say: Read-later apps are great, until 1,000 articles are waiting."><meta name="twitter:card" content="summary_large_image"></head>`;
  if (!html.includes("</head>"))
    throw new Error("No head to add the address to");
  await Bun.write(page, html.replace("</head>", tags));
}
await copyFile(`${import.meta.dir}/images/share.png`, `${outdir}/share.png`);
await copyFile(`${import.meta.dir}/images/pile.webp`, `${outdir}/pile.webp`);
await cp(`${import.meta.dir}/fonts`, `${outdir}/fonts`, { recursive: true });
