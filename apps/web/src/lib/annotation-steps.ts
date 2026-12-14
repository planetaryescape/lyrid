export interface PlacedMark {
  id: string;
  top: number;
}

export function marksInOrder(body: ParentNode | null | undefined) {
  const seen = new Map<string, HTMLElement>();
  for (const mark of body?.querySelectorAll<HTMLElement>(
    ".annotation-mark[data-annotation-id]",
  ) ?? []) {
    const id = mark.dataset.annotationId;
    if (id && !seen.has(id)) seen.set(id, mark);
  }
  return [...seen.values()];
}

export function stepFrom(
  marks: readonly PlacedMark[],
  openId: string | null | undefined,
  delta: 1 | -1,
): number | null {
  const open = marks.findIndex((mark) => mark.id === openId);
  const next =
    open !== -1
      ? open + delta
      : delta === 1
        ? marks.findIndex((mark) => mark.top >= 0)
        : marks.findLastIndex((mark) => mark.top < 0);
  return next >= 0 && next < marks.length ? next : null;
}

export function openMark(mark: HTMLElement) {
  mark.scrollIntoView({
    block: "center",
    behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
      ? "auto"
      : "smooth",
  });
  mark.focus({ preventScroll: true });
  window.getSelection()?.removeAllRanges();
  mark.click();
}
