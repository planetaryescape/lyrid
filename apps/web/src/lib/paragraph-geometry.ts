import { getArticleBody, getParagraphs } from "@planetaryescape/reader";

type Geometry = {
  body: DOMRect;
  elements: HTMLElement[];
  rects: DOMRect[];
};
type CachedElements = {
  elements: HTMLElement[];
  observer?: MutationObserver;
};

const frames = new WeakMap<HTMLElement, Geometry>();
const elementCache = new WeakMap<HTMLElement, CachedElements>();

const articleBody = (container: HTMLElement | null) =>
  container?.matches("[data-article-body]")
    ? container
    : getArticleBody(container);

function clearElementCache(body: HTMLElement) {
  const entry = elementCache.get(body);
  entry?.observer?.disconnect();
  elementCache.delete(body);
}

function cachedParagraphs(body: HTMLElement): HTMLElement[] {
  const cached = elementCache.get(body);
  if (cached) return cached.elements;
  const elements = getParagraphs(body).filter(
    (el) => !el.closest("[data-marginalia-ui]"),
  );
  let observer: MutationObserver | undefined;
  if (typeof MutationObserver !== "undefined") {
    observer = new MutationObserver(() => {
      clearElementCache(body);
      frames.delete(body);
    });
    observer.observe(body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-para", "data-marginalia-ui"],
    });
  }
  elementCache.set(body, { elements, observer });
  return elements;
}

export function paragraphGeometry(
  container: HTMLElement | null,
): Geometry | null {
  const body = articleBody(container);
  if (!body) return null;
  const cached = frames.get(body);
  if (cached) return cached;
  const elements = cachedParagraphs(body);
  const geometry = {
    body: body.getBoundingClientRect(),
    elements,
    rects: elements.map((el) => el.getBoundingClientRect()),
  };
  frames.set(body, geometry);
  requestAnimationFrame(() => {
    if (frames.get(body) === geometry) frames.delete(body);
  });
  return geometry;
}

export function invalidateParagraphGeometry(container: HTMLElement | null) {
  const body = articleBody(container);
  if (!body) return;
  clearElementCache(body);
  frames.delete(body);
}

export function observeParagraphGeometry(
  container: HTMLElement | null,
  measure: () => void,
) {
  let frame = 0;
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      measure();
    });
  };
  schedule();
  window.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
  const resize = new ResizeObserver(schedule);
  if (container) resize.observe(container);
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    window.removeEventListener("scroll", schedule);
    window.removeEventListener("resize", schedule);
  };
}
