import { articleRoot, needsPlate, pageTheme, type Theme } from "./page-theme";

export type Span = [top: number, bottom: number];

export type Column = {
  root: Element;
  top: number;
  bottom: number;
  right: number;
  width: number;
  gutter: boolean;
  blocked: Span[];
  plate: boolean;
  theme: Theme;
};

const READING = "p,li,blockquote,pre,figcaption,td";
const SOLID =
  "img,iframe,video,svg,button,input,canvas,select,textarea,object,embed,[role=button]";
const BESIDE =
  "aside,iframe,[role=complementary],[class*=sidebar],[class*=sidenote],[class*=marginnote],[class*=toc]";
const CLEAR = "rgba(0, 0, 0, 0)";

export function viewportWidth() {
  return document.documentElement.clientWidth || innerWidth;
}

function scrollsAlone(sample: Element) {
  for (
    let node: Element | null = sample;
    node && node !== document.documentElement;
    node = node.parentElement
  )
    if (
      node.scrollHeight > node.clientHeight &&
      /(auto|scroll)/.test(getComputedStyle(node).overflowY) &&
      node !== document.scrollingElement
    )
      return true;
  return false;
}

function papers(sample: Element) {
  const colors = new Set([
    CLEAR,
    getComputedStyle(document.body).backgroundColor,
  ]);
  for (let node: Element | null = sample; node; node = node.parentElement) {
    const { backgroundColor } = getComputedStyle(node);
    if (backgroundColor === CLEAR) continue;
    colors.add(backgroundColor);
    break;
  }
  return colors;
}

function merge(spans: Span[]) {
  const merged: Span[] = [];
  for (const [top, bottom] of spans.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && top <= last[1] + 1) last[1] = Math.max(last[1], bottom);
    else merged.push([top, bottom]);
  }
  return merged;
}

function track(sticky: Element) {
  let parent = sticky.parentElement;
  while (parent && getComputedStyle(parent).display === "contents")
    parent = parent.parentElement;
  return (parent ?? sticky).getBoundingClientRect();
}

function obstacles(
  sample: Element,
  strip: { top: number; bottom: number; left: number; right: number },
) {
  const spans: Span[] = [];
  const paper = papers(sample);
  const seen = new Set<Element>();
  const block = ({ top, bottom }: { top: number; bottom: number }) => {
    const from = Math.max(0, Math.floor(top - strip.top));
    const to = Math.min(strip.bottom, Math.ceil(bottom)) - strip.top;
    if (to > from) spans.push([from, Math.ceil(to)]);
  };
  const crosses = (box: DOMRect, clip: number) =>
    box.width > 1 &&
    box.height > 1 &&
    Math.min(box.right, clip) > strip.left &&
    box.left < strip.right &&
    box.bottom > strip.top &&
    box.top < strip.bottom;
  const visit = (node: Element, clip: number) => {
    if (seen.has(node)) return;
    seen.add(node);
    if (
      node.parentElement === document.documentElement &&
      node.id.startsWith("marginalia-")
    )
      return;
    if (!node.contains(sample)) {
      const box = node.getBoundingClientRect();
      const inside = crosses(box, clip);
      if (!inside && box.width && node.scrollWidth <= node.clientWidth + 1)
        return;
      const style = getComputedStyle(node);
      if (!inside && !box.width && style.display !== "contents") return;
      if (style.visibility === "hidden" || style.opacity === "0") return;
      if (style.overflowX !== "visible") clip = Math.min(clip, box.right);
      if (inside) {
        const bar = box.width > viewportWidth() * 0.6;
        if (style.position === "sticky" && !bar) return block(track(node));
        if (style.position === "fixed" || style.position === "sticky") {
          if (!bar && (box.height > innerHeight * 0.3 || node.matches(BESIDE)))
            block(strip);
          return;
        }
        if (
          node.matches(SOLID) ||
          (node.localName.includes("-") && !node.childElementCount) ||
          !paper.has(style.backgroundColor) ||
          style.backgroundImage !== "none" ||
          parseFloat(style.borderLeftWidth) ||
          parseFloat(style.borderRightWidth)
        )
          return block(box);
        for (const child of node.childNodes) {
          if (child.nodeType !== Node.TEXT_NODE || !child.textContent?.trim())
            continue;
          const words = document.createRange();
          words.selectNodeContents(child);
          for (const line of words.getClientRects())
            if (crosses(line, clip)) block(line);
        }
      }
    }
    for (const child of node.children) visit(child, clip);
  };
  visit(document.body, Infinity);
  for (const node of document.querySelectorAll(BESIDE))
    if (!node.contains(sample)) visit(node, Infinity);
  return merge(spans);
}

function readingEdge(blocks: { right: number; words: number }[]) {
  const total = blocks.reduce((sum, { words }) => sum + words, 0);
  let passed = 0;
  for (const { right, words } of blocks.sort((a, b) => a.right - b.right)) {
    passed += words;
    if (passed >= total * 0.85) return right;
  }
  return 0;
}

export function column(): Column {
  const root = articleRoot();
  let top = Infinity;
  let right = 0;
  let bottom = -Infinity;
  const blocks: { right: number; words: number }[] = [];
  let sample: Element | undefined;
  for (const node of root.querySelectorAll(READING)) {
    const words = node.textContent?.trim().length;
    if (
      !words ||
      node.closest("nav,aside,footer,header,[hidden],[aria-hidden=true]")
    )
      continue;
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    sample ??= node;
    top = Math.min(top, rect.top);
    blocks.push({ right: rect.right, words });
    bottom = Math.max(bottom, rect.bottom);
  }
  if (sample) right = readingEdge(blocks);
  else ({ top, right, bottom } = root.getBoundingClientRect());
  const space = viewportWidth() - right;
  const width = Math.min(340, Math.floor(space - 40));
  const left = right + 24;
  const blocked =
    sample && space >= 300 && !scrollsAlone(sample)
      ? obstacles(sample, { top, bottom, left, right: left + width })
      : null;
  const taken = blocked?.reduce((sum, [from, to]) => sum + to - from, 0) ?? 0;
  return {
    root,
    top,
    bottom,
    right,
    width,
    gutter: !!blocked && taken <= (bottom - top) * 0.35,
    blocked: blocked ?? [],
    plate: !!blocked && !!sample && needsPlate(sample, left + width),
    theme: pageTheme(sample),
  };
}

export function placeFixed(host: HTMLElement, x: number, y: number) {
  const style = host.style;
  const rect = host.getBoundingClientRect();
  const sx = rect.width / (host.offsetWidth || 1) || 1;
  const sy = rect.height / (host.offsetHeight || 1) || 1;
  style.setProperty(
    "left",
    `${(parseFloat(style.left) || 0) + (x - rect.left) / sx}px`,
    "important",
  );
  style.setProperty(
    "top",
    `${(parseFloat(style.top) || 0) + (y - rect.top) / sy}px`,
    "important",
  );
}
