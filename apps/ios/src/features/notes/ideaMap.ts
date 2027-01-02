import type { Native } from "@effect/ui-native";
import { Pan, Pressable } from "@effect/ui-native/kit";
import { symbol, text } from "../../ui/pieces";
import { theme } from "../../ui/theme";
import { serif, type } from "../../ui/type";
import { ideaKindLabel, ideaSymbol } from "./noteText";
import { inkAt, penColor } from "./paper";

type MapNode = {
  readonly key: string;
  readonly kind: string;
  readonly label: string;
  readonly hop: number;
  readonly via?: string | null;
};

type MapEdge = {
  readonly id: string;
  readonly a: string;
  readonly b: string;
  readonly reasons: ReadonlyArray<{
    readonly type: string;
    readonly text: string;
  }>;
  readonly needsAi: boolean;
};

type Point = { readonly x: number; readonly y: number };
type Size = { readonly width: number; readonly height: number };

const card = 92;
const centreSlot = 7;
const ring = [4, 5, 8, 11, 10, 9, 6, 3];

export function ideaSlots(
  centreKey: string,
  nodes: ReadonlyArray<MapNode>,
  edges: ReadonlyArray<MapEdge>,
) {
  const slots = new Map([[centreKey, centreSlot]]);
  const adjacent = nodes.filter((node) => node.hop === 1).slice(0, ring.length);
  adjacent.forEach((node, index) => {
    const slot = ring[Math.floor((index * ring.length) / adjacent.length)];
    if (slot !== undefined) slots.set(node.key, slot);
  });
  const used = new Set(slots.values());
  const available = new Set(
    Array.from({ length: 15 }, (_, index) => index).filter(
      (slot) => !used.has(slot),
    ),
  );
  for (const node of nodes) {
    if (slots.has(node.key)) continue;
    const nearby = edges.flatMap((edge) => {
      const neighbourSlot = () => {
        if (edge.a === node.key) return slots.get(edge.b);
        return edge.b === node.key ? slots.get(edge.a) : undefined;
      };
      const other = neighbourSlot();
      return other === undefined ? [] : [other];
    });
    const distance = (slot: number) =>
      nearby.reduce(
        (sum, other) =>
          sum +
          Math.abs(Math.floor(other / 3) - Math.floor(slot / 3)) +
          Math.abs((other % 3) - (slot % 3)),
        0,
      );
    let best: number | undefined;
    for (const slot of available) {
      if (best === undefined || distance(slot) < distance(best)) best = slot;
    }
    if (best !== undefined) {
      slots.set(node.key, best);
      available.delete(best);
    }
  }
  return slots;
}

export function rowSpan(slots: ReadonlyMap<string, number>): number {
  const rows = [...slots.values()].map((slot) => Math.floor(slot / 3));
  return rows.length === 0 ? 1 : Math.max(...rows) - Math.min(...rows) + 1;
}

export function edgePhrase(edge: MapEdge): string {
  const first = edge.reasons[0];
  if (first === undefined) return "";
  const reasonPhrase = () => {
    if (first.type === "linked") return "you linked these";
    if (first.type === "connection") return "Lyrid noticed";
    if (first.type === "article") {
      return first.text.startsWith("From")
        ? "from this article"
        : "same article";
    }
    if (first.type === "similar") return "close in meaning";
    return first.type === "tag" && first.text.startsWith("Shared tag")
      ? `shared tag${first.text.slice("Shared tag".length)}`
      : first.text;
  };
  const phrase = reasonPhrase();
  return edge.reasons.length > 1
    ? `${phrase} +${edge.reasons.length - 1}`
    : phrase;
}

function trimmed(a: Point, sizeA: Size, b: Point, sizeB: Size): Array<Point> {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  if (length <= 0.5) return [a, b];
  const reach = (size: Size) => {
    const tx =
      Math.abs(dx) > 0.001 ? (size.width / 2 + 4) / Math.abs(dx) : Infinity;
    const ty =
      Math.abs(dy) > 0.001 ? (size.height / 2 + 4) / Math.abs(dy) : Infinity;
    return Math.min(Math.min(tx, ty) * length, length * 0.48);
  };
  const from = reach(sizeA);
  const to = reach(sizeB);
  return [
    { x: a.x + (dx / length) * from, y: a.y + (dy / length) * from },
    { x: b.x - (dx / length) * to, y: b.y - (dy / length) * to },
  ];
}

function blocked(a: number, b: number, used: ReadonlySet<number>): boolean {
  const rowA = Math.floor(a / 3);
  const rowB = Math.floor(b / 3);
  const colA = a % 3;
  const colB = b % 3;
  if (colA === colB) {
    for (let r = Math.min(rowA, rowB) + 1; r < Math.max(rowA, rowB); r++) {
      if (used.has(r * 3 + colA)) return true;
    }
  }
  if (rowA === rowB) {
    for (let c = Math.min(colA, colB) + 1; c < Math.max(colA, colB); c++) {
      if (used.has(rowA * 3 + c)) return true;
    }
  }
  return (
    Math.abs(rowA - rowB) === 2 &&
    Math.abs(colA - colB) === 2 &&
    used.has(((rowA + rowB) / 2) * 3 + (colA + colB) / 2)
  );
}

function detour(options: {
  readonly a: number;
  readonly b: number;
  readonly pointA: Point;
  readonly pointB: Point;
  readonly sizeA: Size;
  readonly sizeB: Size;
  readonly column: number;
  readonly top: number;
  readonly offset: number;
}): Array<Point> {
  const { a, b, pointA, pointB, sizeA, sizeB, column, top, offset } = options;
  const colA = a % 3;
  const colB = b % 3;
  const rowA = Math.floor(a / 3);
  const rowB = Math.floor(b / 3);
  const gutter = (upper: number, lower: number) =>
    offset + (Math.max(upper, lower) - top) * card;
  if (colA === colB) {
    const channel = (colA === 2 ? 2 : 1) * column;
    const side = channel >= pointA.x ? 1 : -1;
    const exit = { x: pointA.x + side * (sizeA.width / 2 + 4), y: pointA.y };
    const enter = { x: pointB.x + side * (sizeB.width / 2 + 4), y: pointB.y };
    return [exit, { x: channel, y: exit.y }, { x: channel, y: enter.y }, enter];
  }
  if (rowA === rowB) {
    const channel =
      rowA > top ? gutter(rowA - 1, rowA) : gutter(rowA, rowA + 1);
    const side = channel >= pointA.y ? 1 : -1;
    const exit = { x: pointA.x, y: pointA.y + side * (sizeA.height / 2 + 4) };
    const enter = { x: pointB.x, y: pointB.y + side * (sizeB.height / 2 + 4) };
    return [exit, { x: exit.x, y: channel }, { x: enter.x, y: channel }, enter];
  }
  const channelX = (colA === 0 ? 1 : 2) * column;
  const channelY = gutter(Math.floor((rowA + rowB) / 2), rowB);
  const sideX = channelX >= pointA.x ? 1 : -1;
  const sideY = channelY >= pointB.y ? 1 : -1;
  const exit = { x: pointA.x + sideX * (sizeA.width / 2 + 4), y: pointA.y };
  const enter = { x: pointB.x, y: pointB.y + sideY * (sizeB.height / 2 + 4) };
  return [
    exit,
    { x: channelX, y: exit.y },
    { x: channelX, y: channelY },
    { x: enter.x, y: channelY },
    enter,
  ];
}

function stroke<M>(
  h: Native.H<M>,
  options: {
    readonly id: string;
    readonly points: ReadonlyArray<Point>;
    readonly weight: number;
    readonly color: Native.Color;
    readonly dashed: boolean;
  },
) {
  return options.points.slice(1).flatMap((end, index) => {
    const start = options.points[index] ?? end;
    const length = Math.hypot(end.x - start.x, end.y - start.y);
    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const dashes = options.dashed ? Math.ceil(length / 7) : 1;
    return Array.from({ length: dashes }, (_, dash) => {
      const run = options.dashed ? Math.min(3, length - dash * 7) : length;
      const middle = (options.dashed ? dash * 7 : 0) + run / 2;
      return h.view.key(`${options.id}-${index}-${dash}`).style({
        position: "absolute",
        left: start.x + Math.cos(angle) * middle - run / 2,
        top: start.y + Math.sin(angle) * middle - options.weight / 2,
        width: run,
        height: options.weight,
        backgroundColor: options.color,
        transform: [{ rotate: `${angle}rad` }],
      });
    });
  });
}

export function ideaGeometry(options: {
  readonly centreKey: string;
  readonly nodes: ReadonlyArray<MapNode>;
  readonly edges: ReadonlyArray<MapEdge>;
  readonly width: number;
  readonly minRows: number;
}) {
  const slots = ideaSlots(options.centreKey, options.nodes, options.edges);
  const used = new Set(slots.values());
  const rows = [...used].map((slot) => Math.floor(slot / 3));
  const top = Math.min(...rows);
  const actual = Math.max(...rows) - top + 1;
  const shown = Math.max(options.minRows, actual);
  const column = options.width / 3;
  const captioned = column >= 180;
  const row = captioned ? card + 18 : card;
  const offset = ((shown - actual) * row) / 2;
  return {
    slots,
    used,
    top,
    column,
    captioned,
    offset,
    height: shown * row,
    point: (slot: number) => ({
      x: ((slot % 3) + 0.5) * column,
      y: offset + (Math.floor(slot / 3) - top + 0.5) * row,
    }),
    size: (slot: number) => ({
      width: Math.max(44, column - (slot === centreSlot ? 6 : 14)),
      height: card - (slot === centreSlot ? 6 : 16),
    }),
  };
}

export function ideaDropTarget(
  geometry: ReturnType<typeof ideaGeometry>,
  source: string,
  dx: number,
  dy: number,
): string | undefined {
  const from = geometry.slots.get(source);
  if (from === undefined) return undefined;
  const start = geometry.point(from);
  return [...geometry.slots].find(([key, slot]) => {
    const at = geometry.point(slot);
    const size = geometry.size(slot);
    return (
      key !== source &&
      Math.abs(start.x + dx - at.x) <= size.width / 2 &&
      Math.abs(start.y + dy - at.y) <= size.height / 2
    );
  })?.[0];
}

function nodeCard<M>(
  h: Native.H<M>,
  node: MapNode,
  options: {
    readonly slot: number;
    readonly at: Point;
    readonly size: Size;
    readonly onPress: M;
    readonly onLongPress: M;
    readonly onRelease: M;
    readonly lift: { readonly dx: number; readonly dy: number } | undefined;
    readonly target: boolean;
    readonly reduceMotion: boolean;
  },
) {
  const centre = options.slot === centreSlot;
  const outer = node.hop === 2;
  const nodeColor = () => {
    if (outer) return theme.muted;
    if (node.kind === "note" || node.kind === "highlight") return penColor();
    return node.kind === "answer" ? theme.pencil : theme.ink;
  };
  const color = nodeColor();
  const depth = () => {
    if (options.lift !== undefined) return 3;
    if (centre) return 2;
    return outer ? 0 : 1;
  };
  return Pressable(h, {
    props: {
      delayLongPress: 400,
      pressedStyle: {
        opacity: 0.8,
        ...(options.reduceMotion ? {} : { transform: [{ scale: 0.96 }] }),
      },
    },
    onPress: options.onPress,
    onLongPress: () => options.onLongPress,
    onPressOut: () => options.onRelease,
  })
    .key(`map-node-${node.key}`)
    .prop("testID", `map-node-${node.key}`)
    .prop("accessible", true)
    .prop("role", "button")
    .prop("accessibilityLabel", `${ideaKindLabel(node.kind)}. ${node.label}`)
    .prop("accessibilityState", { selected: centre })
    .style({
      position: "absolute",
      left: options.at.x - options.size.width / 2,
      top: options.at.y - options.size.height / 2,
      width: options.size.width,
      height: options.size.height,
      paddingHorizontal: 6,
      alignItems: "center",
      justifyContent: "center",
      gap: 4,
      backgroundColor: outer ? theme.page : theme.surface,
      borderWidth: centre || options.target ? 1.5 : 1,
      borderColor:
        centre || options.target ? inkAt(0.55) : inkAt(outer ? 0.11 : 0.18),
      borderRadius: centre ? 14 : 11,
      ...(centre
        ? {
            shadowColor: "#000000",
            shadowOpacity: 0.14,
            shadowRadius: 8,
            shadowOffset: { width: 0, height: 3 },
          }
        : {}),
      zIndex: depth(),
      transform:
        options.lift === undefined
          ? []
          : [
              { translateX: options.lift.dx },
              { translateY: options.lift.dy },
              { scale: 1.05 },
            ],
    })
    .children(
      symbol(h, ideaSymbol(node.kind), { size: centre ? 16 : 12, color }),
      text(
        h,
        node.label === "" ? ideaKindLabel(node.kind) : node.label,
        {
          fontSize: centre ? 15 : 12,
          lineHeight: centre ? 20 : 16,
          fontWeight: centre ? "600" : "400",
          textAlign: "center",
          ...(node.kind === "answer" ? {} : { fontFamily: serif }),
        },
        outer ? theme.muted : theme.ink,
      ).prop("numberOfLines", centre ? 3 : 2),
    );
}

function lineWeight(travelled: boolean, linked: boolean): number {
  if (travelled) return 2.2;
  return linked ? 1.5 : 1;
}

export function ideaMap<M>(
  h: Native.H<M>,
  options: {
    readonly centreKey: string;
    readonly nodes: ReadonlyArray<MapNode>;
    readonly edges: ReadonlyArray<MapEdge>;
    readonly width: number;
    readonly minRows: number;
    readonly lifted: {
      readonly key: string;
      readonly dragging: boolean;
      readonly dx: number;
      readonly dy: number;
    } | null;
    readonly traversed: { readonly from: string; readonly to: string } | null;
    readonly reduceMotion: boolean;
    readonly onSelect: (node: MapNode) => M;
    readonly onSized: (width: number) => NoInfer<M>;
    readonly onLift: (key: string) => NoInfer<M>;
    readonly onRelease: (key: string) => NoInfer<M>;
    readonly onDragStart: NoInfer<M>;
    readonly onDragMove: (dx: number, dy: number) => NoInfer<M>;
    readonly onDragEnd: (dx: number, dy: number) => NoInfer<M>;
    readonly onDragCancel: NoInfer<M>;
    readonly onZoom: (zoom: number) => NoInfer<M>;
  },
) {
  const geometry = ideaGeometry(options);
  const { slots, used, top, column, captioned, offset, height, point, size } =
    geometry;
  const lifted = options.lifted;
  const target =
    lifted === null || !lifted.dragging
      ? undefined
      : ideaDropTarget(geometry, lifted.key, lifted.dx, lifted.dy);
  const captions = new Set<string>();

  const lines = options.edges.flatMap((edge) => {
    const a = slots.get(edge.a);
    const b = slots.get(edge.b);
    if (a === undefined || b === undefined) return [];
    const points = blocked(a, b, used)
      ? detour({
          a,
          b,
          pointA: point(a),
          pointB: point(b),
          sizeA: size(a),
          sizeB: size(b),
          column,
          top,
          offset,
        })
      : trimmed(point(a), size(a), point(b), size(b));
    const linked = edge.reasons.some((reason) => reason.type === "linked");
    const travelled =
      options.traversed !== null &&
      [edge.a, edge.b].includes(options.traversed.from) &&
      [edge.a, edge.b].includes(options.traversed.to);
    const lineStrength = () => {
      if (travelled) return 0.92;
      if (linked) return 0.65;
      return a === centreSlot || b === centreSlot ? 0.42 : 0.22;
    };
    const color = inkAt(lineStrength());
    const dot = travelled ? 5 : 4;
    const dots =
      linked || travelled
        ? [points[0], points[points.length - 1]].flatMap((tip, index) =>
            tip === undefined
              ? []
              : [
                  h.view.key(`dot-${edge.id}-${index}`).style({
                    position: "absolute",
                    left: tip.x - dot / 2,
                    top: tip.y - dot / 2,
                    width: dot,
                    height: dot,
                    borderRadius: dot / 2,
                    backgroundColor: color,
                  }),
                ],
          )
        : [];
    return [
      ...stroke(h, {
        id: `line-${options.centreKey}-${edge.id}`,
        points,
        weight: lineWeight(travelled, linked),
        color,
        dashed: edge.needsAi && !travelled,
      }),
      ...dots,
    ];
  });

  const labels = captioned
    ? options.edges.flatMap((edge) => {
        const a = slots.get(edge.a);
        const b = slots.get(edge.b);
        if (a === undefined || b === undefined || edge.reasons.length === 0) {
          return [];
        }
        const aRow = Math.floor(a / 3);
        const bRow = Math.floor(b / 3);
        const spot = `${aRow + bRow}:${(a % 3) + (b % 3)}`;
        if (
          Math.abs(aRow - bRow) !== 1 ||
          Math.abs((a % 3) - (b % 3)) >= 2 ||
          captions.has(spot)
        ) {
          return [];
        }
        captions.add(spot);
        const above = point(Math.min(a, b));
        const below = point(Math.max(a, b));
        const y =
          (above.y +
            size(Math.min(a, b)).height / 2 +
            below.y -
            size(Math.max(a, b)).height / 2) /
          2;
        const x =
          above.x + ((below.x - above.x) * (y - above.y)) / (below.y - above.y);
        return [
          h.view
            .key(`caption-${edge.id}`)
            .style({
              position: "absolute",
              left: x - column / 2,
              top: y - 7,
              width: column,
              alignItems: "center",
            })
            .children(
              text(
                h,
                edgePhrase(edge),
                {
                  fontSize: 11,
                  backgroundColor: theme.page,
                  paddingHorizontal: 4,
                },
                theme.muted,
              ).prop("numberOfLines", 1),
            ),
        ];
      })
    : [];

  return h.view
    .on("layout", ({ layout }) => options.onSized(layout.width))
    .prop("testID", "idea-map")
    .children(
      h.scroll
        .key("zoom")
        .prop("scrollEnabled", lifted === null)
        .prop("scrollEventThrottle", 32)
        .on("scroll", (scroll) =>
          options.width > 0 && scroll.contentWidth > 0
            ? options.onZoom(scroll.contentWidth / options.width)
            : undefined,
        )
        .prop("maximumZoomScale", 2.5)
        .prop("minimumZoomScale", 1)
        .prop("pinchGestureEnabled", true)
        .prop("bounces", false)
        .prop("showsVerticalScrollIndicator", false)
        .prop("showsHorizontalScrollIndicator", false)
        .style({ height })
        .children(
          Pan(h, {
            props: {
              capture: true,
              threshold: 4,
              blockNative: true,
              cancelable: false,
            },
            onStart: () => (lifted === null ? undefined : options.onDragStart),
            onMove: ({ dx, dy }) => options.onDragMove(dx, dy),
            onEnd: ({ dx, dy }) => options.onDragEnd(dx, dy),
            onCancel: () => options.onDragCancel,
          })
            .style({ width: options.width, height })
            .children(
              ...lines,
              ...labels,
              ...options.nodes.flatMap((node) => {
                const slot = slots.get(node.key);
                return slot === undefined
                  ? []
                  : [
                      nodeCard(h, node, {
                        slot,
                        at: point(slot),
                        size: size(slot),
                        onPress: options.onSelect(node),
                        onLongPress: options.onLift(node.key),
                        onRelease: options.onRelease(node.key),
                        lift: lifted?.key === node.key ? lifted : undefined,
                        target: target === node.key,
                        reduceMotion: options.reduceMotion,
                      }),
                    ];
              }),
            ),
        ),
    );
}

export function ideaLegend<M>(h: Native.H<M>, nodes: ReadonlyArray<MapNode>) {
  const kinds = ["note", "highlight", "answer", "vault", "article"].filter(
    (kind) => nodes.some((node) => node.kind === kind),
  );
  const item = (words: string, name?: string) =>
    h.view
      .key(words)
      .style({
        width: "50%",
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingVertical: 3,
      })
      .children(
        name !== undefined && symbol(h, name, { size: 12, color: theme.muted }),
        text(h, words, { ...type.caption, flexShrink: 1 }, theme.muted),
      );
  return h.view
    .style({ flexDirection: "row", flexWrap: "wrap", paddingTop: 6 })
    .children(
      ...kinds.map((kind) => item(ideaKindLabel(kind), ideaSymbol(kind))),
      item("Larger: the idea you’re on"),
      item("Faint: two steps away"),
    );
}
