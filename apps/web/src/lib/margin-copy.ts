export interface CopiedSource {
  title: string;
  url?: string;
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const paragraphs = (text: string) =>
  text
    .trim()
    .split(/\n{2,}/)
    .filter(Boolean);

const webAddress = (url: string | undefined) =>
  url && /^https?:\/\//i.test(url) ? url : null;

export function marginNoteCopy(
  note: { anchorText: string; content: string },
  source?: CopiedSource,
) {
  const quote = paragraphs(note.anchorText);
  const words = paragraphs(note.content);
  const address = webAddress(source?.url);
  const title = source?.title.trim();
  const from = !title
    ? null
    : address
      ? `— [${title.replace(/([[\]])/g, "\\$1")}](${address.replace(/\(/g, "%28").replace(/\)/g, "%29")})`
      : `— ${title}`;
  const fromHtml = !title
    ? ""
    : address
      ? `<p>— <a href="${escapeHtml(address)}">${escapeHtml(title)}</a></p>`
      : `<p>— ${escapeHtml(title)}</p>`;
  const html = (list: string[]) =>
    list.map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`).join("");
  return {
    text: [
      quote.map((p) => p.replace(/^/gm, "> ")).join("\n>\n"),
      ...words,
      ...(from ? [from] : []),
    ].join("\n\n"),
    html: `<blockquote>${html(quote)}</blockquote>${html(words)}${fromHtml}`,
  };
}

export async function copyMarginNote(
  note: { anchorText: string; content: string },
  source?: CopiedSource,
) {
  const { text, html } = marginNoteCopy(note, source);
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard.write)
    return navigator.clipboard.writeText(text);
  await navigator.clipboard.write([
    new ClipboardItem({
      "text/plain": new Blob([text], { type: "text/plain" }),
      "text/html": new Blob([html], { type: "text/html" }),
    }),
  ]);
}
