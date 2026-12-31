import { articleRoot, pageTheme, type Theme } from "./page-theme";

export type Column = {
  root: Element;
  top: number;
  bottom: number;
  right: number;
  width: number;
  gutter: boolean;
  theme: Theme;
};

export function viewportWidth() {
  return document.documentElement.clientWidth || innerWidth;
}

function occupied(node: Element, root: Element) {
  if (
    node === document.body ||
    node === document.documentElement ||
    node.contains(root) ||
    (node.parentElement === document.documentElement &&
      node.id.startsWith("marginalia-"))
  )
    return false;
  if (
    node.matches(
      "img,iframe,video,svg,button,input,canvas,select,textarea,object,embed,[role=button]",
    )
  )
    return true;
  if (
    Array.from(node.childNodes).some(
      (child) => child.nodeType === Node.TEXT_NODE && child.textContent?.trim(),
    )
  )
    return true;
  const style = getComputedStyle(node);
  return (
    style.backgroundImage !== "none" ||
    (style.backgroundColor !== "rgba(0, 0, 0, 0)" &&
      style.backgroundColor !==
        getComputedStyle(document.body).backgroundColor) ||
    [
      style.borderLeftWidth,
      style.borderTopWidth,
      style.borderRightWidth,
      style.borderBottomWidth,
    ].some((width) => parseFloat(width) > 0)
  );
}

function available(
  root: Element,
  top: number,
  bottom: number,
  left: number,
  width: number,
) {
  for (
    let node: Element | null = root;
    node && node !== document.documentElement;
    node = node.parentElement
  ) {
    if (
      node.scrollHeight > node.clientHeight &&
      /(auto|scroll)/.test(getComputedStyle(node).overflowY) &&
      node !== document.scrollingElement
    )
      return false;
  }
  const checked = new Set<Element>();
  for (
    let y = Math.max(top, 0) + 2;
    y < Math.min(innerHeight, bottom);
    y += 64
  ) {
    for (let x = left + 4; x < left + width; x += 48) {
      for (const element of document.elementsFromPoint(x, y)) {
        if (checked.has(element)) continue;
        checked.add(element);
        if (occupied(element, root)) return false;
      }
    }
  }
  for (const element of document.querySelectorAll(
    "aside,nav,header,footer,form,iframe,img,video,table,[role=complementary],[role=navigation],body > *,main > *,article > *,[class*=sidebar],[class*=toc]",
  )) {
    if (checked.has(element) || element.contains(root)) continue;
    const box = element.getBoundingClientRect();
    if (
      box.width &&
      box.height &&
      box.right > left &&
      box.left < left + width &&
      box.top < bottom &&
      box.bottom > top &&
      (occupied(element, root) || element.textContent?.trim())
    )
      return false;
  }
  return true;
}

export function column(): Column {
  const root = articleRoot();
  let top = Infinity;
  let right = 0;
  let bottom = -Infinity;
  let sample: Element | undefined;
  for (const node of root.querySelectorAll(
    "p,li,blockquote,pre,figcaption,td",
  )) {
    if (
      node.closest("nav,aside,footer,header,[hidden],[aria-hidden=true]") ||
      !node.textContent?.trim()
    )
      continue;
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    sample ??= node;
    top = Math.min(top, rect.top);
    right = Math.max(right, rect.right);
    bottom = Math.max(bottom, rect.bottom);
  }
  if (!sample) ({ top, right, bottom } = root.getBoundingClientRect());
  const space = viewportWidth() - right;
  const width = Math.min(340, Math.floor(space - 40));
  const gutter =
    !!sample &&
    space >= 300 &&
    available(sample, top, bottom, right + 24, width);
  return { root, top, bottom, right, width, gutter, theme: pageTheme(sample) };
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
