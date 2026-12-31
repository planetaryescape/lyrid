import { createHash } from "node:crypto";
import type { Anchor, MarginNote, ReadingMark } from "@lyrid/capture/reading";

export const pages = [
  { name: "blog", gutter: true },
  {
    name: "sidebar",
    gutter: false,
    extra: "<aside>This quote belongs only to the paywalled text.</aside>",
  },
  {
    name: "columns",
    gutter: false,
    extra: "<nav>Contents</nav><aside>Related reading</aside>",
  },
  { name: "narrow", gutter: true, css: "article{max-width:460px}" },
  { name: "full", gutter: false, css: "article{max-width:none}" },
  { name: "dark", gutter: true, css: "body{color:#eee;background:#181a1e}" },
  {
    name: "csp",
    gutter: true,
    headers: { "Content-Security-Policy": "default-src 'none'" },
  },
  { name: "scroll", gutter: false, css: "main{height:90vh;overflow:auto}" },
  {
    name: "transform",
    gutter: true,
    css: "body{position:relative;transform:translateY(14px) scale(.96);transform-origin:top center}",
  },
  {
    name: "zoom",
    gutter: true,
    css: "html{position:relative;zoom:.9;transform:translateY(8px)}",
  },
  {
    name: "toc",
    gutter: false,
    extra: "<header>The field guide</header><aside>On this page</aside>",
    css: "header{position:sticky;top:0;background:#faf9f5}",
  },
  { name: "phone", gutter: false, width: 390 },
  { name: "long", gutter: true },
  { name: "rerender", gutter: true },
  {
    name: "coep",
    gutter: true,
    headers: { "Cross-Origin-Embedder-Policy": "require-corp" },
  },
] as const;
export type PageKind = (typeof pages)[number]["name"];

const paragraphs = [
  "Every map begins with a choice about what to leave out. The river is easy to follow from the bridge, but the line on paper leaves out the sound.",
  "In spring the path bends towards the water. The reeds move in a different direction from the current.",
  "A pause beside the bridge makes the change visible.",
  "A pause beside the bridge makes the change visible.",
  "Beyond the bend a thin line runs across the sand.",
  "The old notebooks recorded the lengh of the channel before the floods.",
  "Only the dry months reveal the boundary between the two banks.",
  "We read “the river” as one name — even when the stream divides in two.",
  "The redblue flags mark the end of the walk.",
  "When a surveyor sets out on foot,",
  "the outline on the map begins to change.",
  "Words repeat here, then words repeat here, then words repeat here.",
  "Below the footbridge a smaller stream carries water in from the north.",
];
const live = [...paragraphs];
live[5] = live[5]!.replace("lengh", "length");
live[7] =
  'We READ "the&nbsp;river" as <a href="#name">one</a> name - even<sup>1</sup> when the st&shy;ream divides in two.';
live[8] = "The red<br>blue flags mark the end of the walk.";
const walk = (index: number) =>
  "Field entry " +
  (index + 1) +
  ". At low tide we followed the narrow track until it reached the edge of the marsh. The wind had shifted since morning and the lines of sand now led back to the village.";
const long = Array.from({ length: 520 }, (_, i) => walk(i));
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
function anchor(
  index: number,
  text = paragraphs[index]!,
  occurrence = 0,
): Anchor {
  return {
    text,
    paragraphIndex: index,
    occurrence,
    paragraphHash: digest(paragraphs[index] ?? text),
  };
}
export const regular = [
  anchor(0, "Every map begins with a choice about what to leave out."),
  anchor(1),
  anchor(2),
  anchor(3),
  anchor(4),
  anchor(5),
  anchor(6),
  anchor(7),
  anchor(8),
  anchor(9, `${paragraphs[9]} ${paragraphs[10]}`),
  anchor(11, "words repeat here", 1),
  anchor(12),
];
export function seeded(kind: string) {
  const anchors =
    kind === "long"
      ? long.slice(0, 300).map((text, i) => anchor(i, text))
      : regular;
  const marks: ReadingMark[] = anchors.map((value, i) => ({
    id: `seed-${i}`,
    kind: "highlight",
    color: "yellow",
    anchor: value,
    createdAt: i,
  }));
  if (kind !== "long") {
    for (const text of [
      "A missing paragraph about the ferry.",
      "This quote belongs only to the paywalled text.",
    ]) {
      marks.push({
        id: `absent-${marks.length}`,
        kind: "highlight",
        color: "yellow",
        createdAt: 1,
        anchor: anchor(44, text),
      });
    }
  }
  const notes: MarginNote[] = [0, 6].map((i) => ({
    id: `m-${i}`,
    kind: "strong_point",
    fallacyName: null,
    anchor: anchors[i]!,
    viewed: false,
    source: null,
    content:
      i === 0
        ? "The map leaves out the sound. What else disappears when a walk becomes a line?"
        : "The season changes what the surveyor can see.",
  }));
  return { marks, notes, paragraphs: kind === "long" ? long : paragraphs };
}
export function fixture(kind: string) {
  const config = pages.find((page) => page.name === kind);
  if (!config) return;
  const style = `
 *{box-sizing:border-box}body{margin:0;color:#232322;background:white;font:19px/1.55 Georgia,serif}
 article{max-width:620px;margin:auto;padding:34px 20px}h1{font:500 38px/1.1 Georgia,serif;letter-spacing:-1px}p{margin:1.1em 0}aside,nav{position:fixed;top:120px;width:220px;padding:20px;border-left:1px solid #ccc}aside{right:30px}nav{left:30px}
 ${"css" in config ? config.css : ""}
 `;
  const blocks = kind === "long" ? long : [...live, ...long.slice(0, 14)];
  const html = `<!doctype html><meta charset=utf-8><title>A field guide to the river</title><style>${style}</style><body>${"extra" in config ? config.extra : ""}<main><article><h1>A field guide to the river</h1>${blocks.map((p, i) => `<p id=p${i}>${p}</p>`).join("")}</article></main><footer>${kind === "sidebar" ? "" : "This quote belongs only to the paywalled text."}</footer></body>`;
  return new Response(
    kind === "csp"
      ? html
          .replace("<article>", '<table width="620"><tr><td><article>')
          .replace("</article>", "</article></td></tr></table>")
      : html,
    {
      headers: {
        "content-type": "text/html;charset=utf-8",
        ...("headers" in config ? config.headers : {}),
      },
    },
  );
}
