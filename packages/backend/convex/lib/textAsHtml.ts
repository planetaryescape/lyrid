const escaped = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const textLines = (text: string) =>
  text
    .toWellFormed()
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

export const linesAsHtml = (lines: readonly string[]) =>
  lines.map((line) => `<p>${escaped(line)}</p>`).join("");

export const textAsHtml = (text: string) => linesAsHtml(textLines(text));
