export const NOTE_GAP = 14;
export const MERGE_WITHIN = 40;
export const COLLAPSE_AFTER = 240;
export const STACK_GAP = 12;
const SAME_LINE = 4;

export interface LayoutNote {
  id: string;
  anchor: number;
  height: number;
  collapsedHeight: number;
  hand?: string;
  mergeable?: boolean;
}

export interface Placement {
  id: string;
  top: number;
  anchor: number;
  collapsed: boolean;
  connector: boolean;
  elbow: number;
}

interface Group {
  anchor: number;
  members: LayoutNote[];
}

function groupNotes(sorted: LayoutNote[]): Group[] {
  const groups: Group[] = [];
  for (const note of sorted) {
    const current = groups.at(-1);
    const first = current?.members[0];
    if (
      current &&
      first &&
      note.mergeable !== false &&
      first.mergeable !== false &&
      note.hand === first.hand &&
      note.anchor - current.anchor <= MERGE_WITHIN
    ) {
      current.members.push(note);
    } else {
      groups.push({ anchor: note.anchor, members: [note] });
    }
  }
  return groups;
}

function groupHeight(group: Group, collapsed: boolean): number {
  const heights = group.members.map((m) =>
    collapsed ? m.collapsedHeight : m.height,
  );
  return (
    heights.reduce((sum, h) => sum + h, 0) +
    STACK_GAP * (group.members.length - 1)
  );
}

interface PlacedGroup {
  group: Group;
  top: number;
  collapsed: boolean;
  height: number;
}

type Span = readonly [top: number, bottom: number];

function besideFree(
  top: number,
  height: number,
  floor: number,
  blocked: readonly Span[],
): number {
  let place = top;
  for (const [from, to] of blocked) {
    if (to <= place || from >= place + height) continue;
    const above = from - NOTE_GAP - height;
    if (place === top && above >= floor && top - above <= to - top)
      return above;
    place = to + NOTE_GAP;
  }
  return place;
}

function isOpen(group: Group, openId: string | undefined): boolean {
  return group.members.some((m) => m.id === openId);
}

function place(
  groups: Group[],
  forced: ReadonlySet<Group>,
  openId: string | undefined,
  blocked: readonly Span[],
): PlacedGroup[] {
  let previousBottom = Number.NEGATIVE_INFINITY;
  return groups.map((group) => {
    const floor = previousBottom + NOTE_GAP;
    const line = Math.max(group.anchor, floor);
    const open = isOpen(group, openId);
    const collapsed =
      !open && (forced.has(group) || line - group.anchor > COLLAPSE_AFTER);
    const height = groupHeight(group, collapsed);
    const top = open ? line : besideFree(line, height, floor, blocked);
    previousBottom = top + height;
    return { group, top, collapsed, height };
  });
}

export function layoutMargin(
  notes: LayoutNote[],
  options: {
    contentEnd?: number;
    openId?: string;
    blocked?: readonly Span[];
  } = {},
): Placement[] {
  const { openId, blocked = [] } = options;
  const order = ({ id, anchor }: LayoutNote) =>
    id === openId ? anchor - SAME_LINE : anchor;
  const sorted = [...notes].sort((a, b) => order(a) - order(b));
  const groups = groupNotes(sorted);
  let placed = place(groups, new Set(), openId, blocked);

  const last = placed.at(-1);
  if (last && options.contentEnd !== undefined) {
    const fullHeight = groupHeight(last.group, false);
    if (last.top + last.height > options.contentEnd + fullHeight) {
      const displaced = new Set(
        placed
          .filter((p) => p.top - p.group.anchor > 1 && !isOpen(p.group, openId))
          .map((p) => p.group),
      );
      placed = place(groups, displaced, openId, blocked);
    }
  }

  return placed.flatMap(({ group, top, collapsed }) => {
    let offset = 0;
    return group.members.map((note, index) => {
      const placement: Placement = {
        id: note.id,
        top: top + offset,
        anchor: note.anchor,
        collapsed,
        connector: index === 0,
        elbow: Math.max(0, top - group.anchor),
      };
      offset += (collapsed ? note.collapsedHeight : note.height) + STACK_GAP;
      return placement;
    });
  });
}
