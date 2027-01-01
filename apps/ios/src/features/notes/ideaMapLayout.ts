export const nodeWidth = 132;
export const nodeHeight = 68;

const innerRadius = 150;
const ringGap = 130;
const spacing = nodeWidth + 16;

type Point = { readonly x: number; readonly y: number };

type LayoutNode = { readonly key: string; readonly hop: number };

type LayoutEdge = { readonly a: string; readonly b: string };

function pointAt(angle: number, radius: number): Point {
  return { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
}

export function layoutIdeas(
  centreKey: string,
  nodes: ReadonlyArray<LayoutNode>,
  edges: ReadonlyArray<LayoutEdge>,
) {
  const inner = nodes.filter((node) => node.key !== centreKey && node.hop <= 1);
  const outer = nodes.filter((node) => node.key !== centreKey && node.hop > 1);
  const radius = Math.max(
    innerRadius,
    (inner.length * spacing) / (2 * Math.PI),
  );
  const angles = new Map(
    inner.map((node, index) => [
      node.key,
      -Math.PI / 2 + (index * 2 * Math.PI) / inner.length,
    ]),
  );
  const positions = new Map<string, Point>([[centreKey, { x: 0, y: 0 }]]);
  for (const [key, angle] of angles) {
    positions.set(key, pointAt(angle, radius));
  }

  const parentAngle = (key: string) => {
    for (const edge of edges) {
      if (edge.a !== key && edge.b !== key) continue;
      const angle = angles.get(edge.a === key ? edge.b : edge.a);
      if (angle !== undefined) return angle;
    }
    return -Math.PI / 2;
  };
  const ordered = outer
    .map((node) => ({ key: node.key, angle: parentAngle(node.key) }))
    .sort((left, right) => left.angle - right.angle);
  const step = (2 * Math.PI) / ordered.length;
  const drift = ordered.map((item, index) => item.angle - index * step);
  const offset = Math.atan2(
    drift.reduce((sum, angle) => sum + Math.sin(angle), 0),
    drift.reduce((sum, angle) => sum + Math.cos(angle), 0),
  );
  const outerRadius = Math.max(
    radius + ringGap,
    (ordered.length * spacing) / (2 * Math.PI),
  );
  ordered.forEach((item, index) => {
    positions.set(item.key, pointAt(offset + index * step, outerRadius));
  });

  const extent = Math.max(
    nodeWidth,
    ...[...positions.values()].map(
      (point) =>
        Math.max(Math.abs(point.x), Math.abs(point.y)) + nodeWidth / 2 + 8,
    ),
  );
  return { positions, extent };
}
