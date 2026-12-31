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

function isOpen(group: Group, openId: string | undefined): boolean {
  return group.members.some((m) => m.id === openId);
}

function place(
  groups: Group[],
  forced: ReadonlySet<Group>,
  openId: string | undefined,
): PlacedGroup[] {
  let previousBottom = Number.NEGATIVE_INFINITY;
  return groups.map((group) => {
    const top = Math.max(group.anchor, previousBottom + NOTE_GAP);
    const collapsed =
      !isOpen(group, openId) &&
      (forced.has(group) || top - group.anchor > COLLAPSE_AFTER);
    const height = groupHeight(group, collapsed);
    previousBottom = top + height;
    return { group, top, collapsed, height };
  });
}

export function layoutMargin(
  notes: LayoutNote[],
  options: { contentEnd?: number; openId?: string } = {},
): Placement[] {
  const { openId } = options;
  const order = ({ id, anchor }: LayoutNote) =>
    id === openId ? anchor - SAME_LINE : anchor;
  const sorted = [...notes].sort((a, b) => order(a) - order(b));
  const groups = groupNotes(sorted);
  let placed = place(groups, new Set(), openId);

  const last = placed.at(-1);
  if (last && options.contentEnd !== undefined) {
    const fullHeight = groupHeight(last.group, false);
    if (last.top + last.height > options.contentEnd + fullHeight) {
      const displaced = new Set(
        placed
          .filter((p) => p.top - p.group.anchor > 1 && !isOpen(p.group, openId))
          .map((p) => p.group),
      );
      placed = place(groups, displaced, openId);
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
