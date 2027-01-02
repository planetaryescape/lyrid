const entities: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "\u2014",
  ndash: "\u2013",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
};

function decode(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
    if (!name.startsWith("#")) return entities[name.toLowerCase()] ?? whole;
    const code = /^#x/i.test(name)
      ? Number.parseInt(name.slice(2), 16)
      : Number.parseInt(name.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

const lines = (text: string) =>
  text
    .split(/[\r\n\u2028\u2029]+/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line !== "");

const letters = (parts: ReadonlyArray<string>) =>
  parts.join("").replace(/\s/g, "").length;

export function articleParagraphs(
  content: string,
  html: string,
): ReadonlyArray<string> {
  const plain = lines(decode(content));
  const blocks = lines(
    decode(
      html
        .replace(/<(script|style|nav|footer)\b[\s\S]*?<\/\1>/gi, " ")
        .replace(/\s+/g, " ")
        .replace(
          /<\/?(p|div|h[1-6]|li|ul|ol|blockquote|pre|br|tr|table|section|article|figure|figcaption)\b[^>]*>/gi,
          "\n",
        )
        .replace(/<[^>]*>/g, ""),
    ),
  );
  return blocks.length > 0 && letters(blocks) * 10 >= letters(plain) * 9
    ? blocks
    : plain;
}
