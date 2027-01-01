import type { Native } from "@effect/ui-native";
import { Pan, Pressable } from "@effect/ui-native/kit";
import { button, caption, colors } from "../kit";
import { layoutIdeas, nodeHeight, nodeWidth } from "./ideaMapLayout";
import { ideaKindLabel } from "./noteText";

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
  readonly reasons: ReadonlyArray<{ readonly type: string }>;
};

export function ideaMap<M>(
  h: Native.H<M>,
  options: {
    readonly centreKey: string;
    readonly nodes: ReadonlyArray<MapNode>;
    readonly edges: ReadonlyArray<MapEdge>;
    readonly pan: { readonly x: number; readonly y: number };
    readonly zoom: number;
    readonly onSelect: (node: MapNode) => M;
    readonly onPanStart: M;
    readonly onPanMove: (dx: number, dy: number) => M;
    readonly onZoomIn: M;
    readonly onZoomOut: M;
    readonly onRecentre: M;
  },
) {
  const { positions, extent } = layoutIdeas(
    options.centreKey,
    options.nodes,
    options.edges,
  );

  return h.view.style({ gap: 8 }).children(
    Pan(h, {
      props: { capture: true, cancelable: false, threshold: 6 },
      onStart: () => options.onPanStart,
      onMove: ({ dx, dy }) => options.onPanMove(dx, dy),
    })
      .prop("testID", "idea-map")
      .style({
        height: 420,
        overflow: "hidden",
        borderWidth: 1,
        borderColor: colors.line,
        borderRadius: 12,
      })
      .children(
        h.view
          .style({
            position: "absolute",
            left: "50%",
            top: "50%",
            width: extent * 2,
            height: extent * 2,
            marginLeft: -extent,
            marginTop: -extent,
            transform: [
              { translateX: options.pan.x },
              { translateY: options.pan.y },
              { scale: options.zoom },
            ],
          })
          .children(
            ...options.edges.map((edge) => {
              const a = positions.get(edge.a);
              const b = positions.get(edge.b);
              if (a === undefined || b === undefined) return false;
              const length = Math.hypot(b.x - a.x, b.y - a.y);
              const linked = edge.reasons.some(
                (reason) => reason.type === "linked",
              );
              return h.view.key(`line-${edge.id}`).style({
                position: "absolute",
                left: extent + (a.x + b.x) / 2 - length / 2,
                top: extent + (a.y + b.y) / 2 - 1,
                width: length,
                height: linked ? 2 : 1,
                backgroundColor: colors.soft,
                opacity: linked ? 0.8 : 0.4,
                transform: [
                  { rotate: `${Math.atan2(b.y - a.y, b.x - a.x)}rad` },
                ],
              });
            }),
            ...options.nodes.map((node) => {
              const point = positions.get(node.key);
              if (point === undefined) return false;
              const chosen = node.key === options.centreKey;
              return Pressable(h, {
                props: { pressedStyle: { opacity: 0.7 } },
                onPress: options.onSelect(node),
              })
                .key(`map-node-${node.key}`)
                .prop("testID", `map-node-${node.key}`)
                .prop("accessible", true)
                .prop("role", "button")
                .prop(
                  "accessibilityLabel",
                  `${ideaKindLabel(node.kind)}, ${node.label}`,
                )
                .prop("accessibilityState", { selected: chosen })
                .style({
                  position: "absolute",
                  left: extent + point.x - nodeWidth / 2,
                  top: extent + point.y - nodeHeight / 2,
                  width: nodeWidth,
                  height: nodeHeight,
                  paddingHorizontal: 8,
                  justifyContent: "center",
                  gap: 2,
                  backgroundColor: colors.paper,
                  borderWidth: chosen ? 2 : 1,
                  borderColor: chosen ? colors.ink : colors.line,
                  borderRadius: 10,
                })
                .children(
                  h.text
                    .prop("numberOfLines", 1)
                    .style({ color: colors.soft, fontSize: 11 })
                    .children(ideaKindLabel(node.kind)),
                  h.text
                    .prop("numberOfLines", 2)
                    .style({
                      color: colors.ink,
                      fontSize: 13,
                      fontWeight: chosen ? "700" : "400",
                    })
                    .children(node.label),
                );
            }),
          ),
      ),
    h.view
      .style({ flexDirection: "row", flexWrap: "wrap", gap: 10 })
      .children(
        button(h, "Zoom in", options.onZoomIn),
        button(h, "Zoom out", options.onZoomOut),
        button(h, "Centre", options.onRecentre),
      ),
    caption(h, "Drag to move around. Tap an idea to open it."),
  );
}
