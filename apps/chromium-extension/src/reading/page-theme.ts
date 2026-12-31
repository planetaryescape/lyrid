export type Theme = "light" | "dark";

export function articleRoot() {
  const articles = Array.from(document.querySelectorAll("article")).filter(
    (node) => !node.closest("aside,nav,footer,[hidden]"),
  );
  if (articles.length > 0) {
    return articles.reduce((best, node) =>
      node.querySelectorAll("p").length > best.querySelectorAll("p").length
        ? node
        : best,
    );
  }
  return (
    document.querySelector("main,[role=main]") ??
    document.body ??
    document.documentElement
  );
}

export function pageTheme(
  sample: Element = articleRoot().querySelector("p") ?? articleRoot(),
): Theme {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return "light";
  const layers: string[] = [];
  for (let node: Element | null = sample; node; node = node.parentElement) {
    layers.push(getComputedStyle(node).backgroundColor);
  }
  const scheme = getComputedStyle(document.documentElement).colorScheme;
  context.fillStyle =
    scheme.includes("dark") &&
    (!scheme.includes("light") ||
      matchMedia("(prefers-color-scheme:dark)").matches)
      ? "#121212"
      : "#fff";
  context.fillRect(0, 0, 1, 1);
  for (const color of layers.reverse()) {
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
  }
  const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
  const linear = (value: number) =>
    value <= 10 ? value / 3294.6 : ((value / 255 + 0.055) / 1.055) ** 2.4;
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b) < 0.18
    ? "dark"
    : "light";
}
