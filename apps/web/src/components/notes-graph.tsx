"use client";
import { api } from "@marginalia/backend/convex/_generated/api";
import { useAction, useConvex, useQuery } from "convex/react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Skeleton, SkeletonBar } from "@/components/in-place";
import { Keycap } from "@/components/keycap";
import { authClient } from "@/lib/auth-client";
import { discoveryInvalidation } from "@/lib/discovery-invalidation";
import type { Graph, GraphEdge, GraphNode, NodeKind } from "@/lib/idea-kinds";
import { KIND_LABELS } from "@/lib/idea-kinds";
import { SessionCache } from "@/lib/session-cache";
import { useShortcuts } from "@/lib/shortcuts";
import { useDiscoveryRevision } from "@/lib/use-discovery-revision";
import { invalidateTopicSearchCache } from "@/lib/use-topic-search";
import { IdeaGraphLegend, IdeaGraphView } from "./idea-graph-view";
import { Composer, EdgePanel, type NodeDetail, NodePanel } from "./idea-panel";

type Panel =
  | { kind: "closed" }
  | { kind: "node" }
  | { kind: "edge"; edgeId: string }
  | { kind: "compose"; prompt?: string };

type GraphRequest = {
  key: string;
  navigation: number;
  generation: number;
  revision: string | null;
  cached?: Graph;
};

const SEARCH_DELAY_MS = 200;
const PREWARM_TTL_MS = 60_000;
const PREWARM_MAX_ENTRIES = 64;
const WARM_BATCH_SIZE = 5;
const MAX_WARM_LEAVES = 14;
const FIRST_RING_LIMIT = 7;

function detailCacheKey(key: string, via?: string) {
  return JSON.stringify([key, via ?? null]);
}

function optimisticGraph(
  current: Graph,
  targetKey: string,
  centreOverride?: GraphNode,
): Graph {
  const direct = new Set<string>();
  for (const edge of current.edges) {
    if (edge.a === targetKey) direct.add(edge.b);
    else if (edge.b === targetKey) direct.add(edge.a);
  }
  let ringCount = 0;
  const nodes: GraphNode[] = current.nodes.map((node) => {
    let hop: 0 | 1 | 2;
    if (node.key === targetKey) {
      hop = 0;
      if (centreOverride) return { ...centreOverride, hop: 0 };
    } else if (direct.has(node.key) && ringCount < FIRST_RING_LIMIT) {
      ringCount += 1;
      hop = 1;
    } else {
      hop = 2;
    }
    return { ...node, hop };
  });
  return { centre: targetKey, nodes, edges: current.edges };
}

/** Keeps the last answer on screen while a new one loads, so the map doesn't blink. */
function useLatest<T>(value: T | undefined): T | undefined {
  const last = useRef<T | undefined>(undefined);
  if (value !== undefined) last.current = value;
  return last.current;
}

/**
 * The measured width of an element, with a fallback before it is measured.
 * The element mounts only once there is a map to draw, so it is found through
 * a callback ref: an effect on a plain ref would run before it exists.
 */
const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

function useWidth(fallback: number) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(fallback);
  useIsomorphicLayoutEffect(() => {
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.floor(entry.contentRect.width) || fallback),
    );
    observer.observe(element);
    setWidth(Math.floor(element.getBoundingClientRect().width) || fallback);
    return () => observer.disconnect();
  }, [element, fallback]);
  return [setElement, width] as const;
}

/**
 * Notes as a small map around one idea (D-DES-062). Opens on the latest note;
 * walking to a neighbour, searching, or writing a connected note all move the
 * same map. The list view is one click away through `toggle`.
 */
export function NotesGraph({
  toggle,
  embedded = false,
  active = true,
}: {
  toggle: ReactNode;
  embedded?: boolean;
  active?: boolean;
}) {
  const { data: session } = authClient.useSession();
  const sessionId = session?.session.id ?? null;
  if (sessionId) {
    return (
      <SessionNotesGraph
        key={sessionId}
        sessionId={sessionId}
        toggle={toggle}
        embedded={embedded}
        active={active}
      />
    );
  }
  return embedded ? (
    <div />
  ) : (
    <main id="main-content" tabIndex={-1} aria-label="Your notes" />
  );
}

function SessionNotesGraph({
  toggle,
  sessionId,
  embedded,
  active,
}: {
  toggle: ReactNode;
  sessionId: string;
  embedded: boolean;
  active: boolean;
}) {
  const convex = useConvex();
  const [neighbours] = useState(
    () => new SessionCache<{ key: string; via?: string }[]>(20, 60_000),
  );
  neighbours.forScope(sessionId);
  const [snapshots] = useState(() => new SessionCache<Graph>(20, 60_000));
  snapshots.forScope(sessionId);
  const [details] = useState(() => new SessionCache<NodeDetail>(32, 60_000));
  details.forScope(sessionId);
  const revision = useDiscoveryRevision(sessionId, (token) => {
    neighbours.observeRevision(token);
    snapshots.observeRevision(token);
    details.observeRevision(token);
  });
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    const off = discoveryInvalidation.subscribe(() => {
      neighbours.invalidate();
      snapshots.invalidate();
      details.invalidate();
    });
    return () => {
      mounted.current = false;
      off();
    };
  }, [neighbours, snapshots, details]);
  const [centre, setCentre] = useState<string | undefined>();
  const [navigation, setNavigation] = useState(0);
  const [centreVia, setCentreVia] = useState<string | undefined>();
  const [history, setHistory] = useState<{ key: string; via?: string }[]>([]);
  const [forwardHistory, setForwardHistory] = useState<
    { key: string; via?: string }[]
  >([]);
  const [panel, setPanel] = useState<Panel>({ kind: "node" });
  const [similar, setSimilar] = useState<{
    sessionId: string;
    navigation: number;
    for: string;
    hints: { key: string; via?: string }[];
    cacheable: boolean;
  } | null>(null);
  const [addedKey, setAddedKey] = useState<string | null>(null);
  // The note just written, asked to be on the map whatever else is near it
  const [pinned, setPinned] = useState<string | undefined>();
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [missingNotice, setMissingNotice] = useState(false);
  const [savedEpoch, setSavedEpoch] = useState<{ token: string } | null>(null);
  const [stageRef, stageWidth] = useWidth(770);

  const findSimilar = useAction(api.actions.ideaNeighbours.similar);
  const warmLeaves = useAction(api.actions.ideaNeighbours.warm);
  const [armedTick, setArmedTick] = useState(0);

  // The map's own centre, as the server resolved it (the latest note until one is chosen)
  const [resolved, setResolved] = useState<string | undefined>();
  const requestKey = JSON.stringify([
    centre ?? null,
    centreVia ?? null,
    pinned ?? null,
  ]);
  const [request, setRequest] = useState<GraphRequest | null>(null);
  const [complete, setComplete] = useState<{
    request: GraphRequest;
    graph: Graph;
  } | null>(null);
  let ticket = request;
  // A successful connected-note write necessarily advances an epoch. Its
  // explicit pinned refresh waits for that signal rather than reserving the
  // old epoch, being fenced, and falsely claiming the note is already drawn.
  const waitingForSave =
    savedEpoch !== null && revision.token === savedEpoch.token;
  // Only the outstanding explicit save may advance its graph reservation as
  // indexing commits overtake it. This ends at the first complete pinned map;
  // ordinary receipt never refreshes a view or starts a semantic action.
  const pinnedPending =
    pinned &&
    !(
      complete?.request.key === requestKey &&
      complete.request.navigation === navigation
    );
  // Capture the epoch BEFORE starting the graph query, not when it resolves.
  // A changed epoch fences publication but does not restart the active view.
  if (
    revision.settled &&
    !waitingForSave &&
    (!ticket ||
      ticket.key !== requestKey ||
      ticket.navigation !== navigation ||
      (pinnedPending && ticket.revision !== revision.token))
  ) {
    ticket = {
      key: requestKey,
      navigation,
      generation: snapshots.generation,
      revision: revision.token ?? null,
      cached: revision.usable ? snapshots.get(requestKey) : undefined,
    };
    // Conditional render adjustment scopes the request before querying, without
    // a mutable ref leaking a reservation from an abandoned concurrent render.
    setRequest(ticket);
  }
  const armedSnapshot =
    revision.usable && !pinned && ticket?.generation === snapshots.generation
      ? snapshots.get(requestKey)
      : undefined;
  const snapshot =
    ticket?.cached ??
    armedSnapshot ??
    (complete?.request === ticket ? complete?.graph : undefined);
  const response = useQuery(
    api.discoveryRevision.graph,
    !revision.settled || waitingForSave || snapshot
      ? "skip"
      : {
          session: sessionId,
          revision: ticket?.revision ?? null,
          centre,
          centreVia,
          similar:
            similar &&
            similar.sessionId === sessionId &&
            similar.navigation === navigation &&
            similar.for === (centre ?? resolved)
              ? similar.hints
              : undefined,
          pin: pinned,
        },
  );
  const live =
    ticket?.generation === snapshots.generation &&
    response?.revision === ticket?.revision
      ? (response?.graph ?? undefined)
      : undefined;
  const resolvedGraph = snapshot ?? live;
  const latestGraph = useLatest(resolvedGraph);
  const latestMultiNodeGraph = useLatest(
    resolvedGraph && resolvedGraph.nodes.length > 1 ? resolvedGraph : undefined,
  );
  const similarSettled = Boolean(
    similar &&
      similar.sessionId === sessionId &&
      similar.navigation === navigation &&
      similar.for === (live?.centre ?? centre),
  );
  const graph = useMemo(() => {
    if (snapshot) return snapshot;
    if (live) {
      if (
        !pinned &&
        live.centre &&
        live.nodes.length <= 1 &&
        !similarSettled &&
        latestMultiNodeGraph?.nodes.some((n) => n.key === live.centre)
      ) {
        const liveCentreNode = live.nodes.find((n) => n.key === live.centre);
        return optimisticGraph(
          latestMultiNodeGraph,
          live.centre,
          liveCentreNode,
        );
      }
      return live;
    }
    if (
      centre &&
      latestGraph &&
      latestGraph.centre !== centre &&
      latestGraph.nodes.some((n) => n.key === centre)
    ) {
      return optimisticGraph(latestGraph, centre);
    }
    return latestGraph;
  }, [
    snapshot,
    live,
    pinned,
    similarSettled,
    latestMultiNodeGraph,
    centre,
    latestGraph,
  ]);
  const graphCentre = graph?.centre ?? undefined;
  useEffect(() => setResolved(graphCentre), [graphCentre]);
  // The chosen idea was deleted: the server fell back to the latest note
  useEffect(() => {
    if (live && centre && live.centre !== centre) {
      setCentre(undefined);
      setMissingNotice(true);
    }
  }, [live, centre]);

  // Vector search only runs in actions: ask once per centre, and the map folds it in
  // A vault idea is recentred from the passage that matched, not the file's opening
  const viaOf = (key: string | undefined) =>
    graph?.nodes.find((n) => n.key === key)?.via;
  const graphCentreVia = viaOf(graphCentre);
  const centreRevision = JSON.stringify(
    graph?.nodes.find((node) => node.key === graphCentre),
  );
  useEffect(() => {
    if (
      !graphCentre ||
      !sessionId ||
      snapshot ||
      pinned ||
      !revision.settled ||
      ticket?.generation !== snapshots.generation
    )
      return;
    if (
      centre &&
      (centre !== graphCentre ||
        (centreVia !== undefined && centreVia !== graphCentreVia))
    )
      return;
    const key = `${graphCentre}:${graphCentreVia ?? ""}:${centreRevision}`;
    const cached =
      ticket && ticket.revision !== null ? neighbours.get(key) : undefined;
    if (cached) {
      setSimilar({
        sessionId,
        navigation,
        for: graphCentre,
        hints: cached,
        cacheable: true,
      });
      return;
    }
    let current = true;
    const generation = neighbours.generation;
    findSimilar({ key: graphCentre, via: graphCentreVia })
      .then((hints) => {
        if (!current || generation !== neighbours.generation) return;
        if (ticket && ticket.revision !== null)
          neighbours.set(key, hints, generation);
        setSimilar({
          sessionId,
          navigation,
          for: graphCentre,
          hints,
          cacheable: true,
        });
      })
      // Without neighbours by meaning the other connections still draw the map
      .catch(() => {
        if (current && generation === neighbours.generation)
          setSimilar({
            sessionId,
            navigation,
            for: graphCentre,
            hints: [],
            cacheable: false,
          });
      });
    return () => {
      current = false;
    };
  }, [
    graphCentre,
    graphCentreVia,
    centreRevision,
    findSimilar,
    neighbours,
    sessionId,
    centre,
    centreVia,
    navigation,
    snapshot,
    revision.settled,
    snapshots,
    ticket,
    pinned,
  ]);

  useEffect(() => {
    // Only a fully folded graph is reusable; a base graph remains progressive.
    if (
      !live ||
      !ticket ||
      ticket.generation !== snapshots.generation ||
      (live.centre &&
        !pinned &&
        (!similar ||
          similar.navigation !== navigation ||
          similar.for !== live.centre))
    )
      return;
    // The pinned refresh folds the active view's existing hints, not a new
    // semantic action. They are server-rechecked but not a reusable new epoch.
    if (!pinned && revision.usable && (!live.centre || similar?.cacheable)) {
      snapshots.set(requestKey, live, ticket.generation);
      // Alias the initially server-selected centre for A -> B -> A navigation.
      if (!centre && live.centre)
        snapshots.set(
          JSON.stringify([live.centre, centreVia ?? null, pinned ?? null]),
          live,
          ticket.generation,
        );
    }
    setComplete({ request: ticket, graph: live });
  }, [
    live,
    similar,
    navigation,
    snapshots,
    requestKey,
    centre,
    centreVia,
    pinned,
    revision.usable,
    ticket,
  ]);

  const openKey = centre ?? graphCentre;
  const openVia = centre ? centreVia : graphCentreVia;
  const labels = useMemo(
    () => new Map(graph?.nodes.map((n) => [n.key, n.label]) ?? []),
    [graph?.nodes],
  );
  const nodeByKey = useMemo(
    () => new Map(graph?.nodes.map((n) => [n.key, n]) ?? []),
    [graph?.nodes],
  );
  const edge: GraphEdge | undefined =
    panel.kind === "edge"
      ? graph?.edges.find((e) => e.id === panel.edgeId)
      : undefined;

  const onDetailLoaded = useCallback(
    (key: string, via: string | undefined, detail: NodeDetail) => {
      if (!revision.usable) return;
      details.set(detailCacheKey(key, via), detail, details.generation);
    },
    [details, revision.usable],
  );

  const prewarmedRef = useRef<{
    revision: string | null | undefined;
    entries: Map<string, number>;
  }>({ revision: undefined, entries: new Map() });

  const claimPrewarm = useCallback(
    (entryKey: string) => {
      const now = Date.now();
      if (prewarmedRef.current.revision !== revision.token) {
        prewarmedRef.current = { revision: revision.token, entries: new Map() };
      }
      const expiresAt = prewarmedRef.current.entries.get(entryKey);
      if (expiresAt !== undefined && expiresAt > now) return false;
      prewarmedRef.current.entries.delete(entryKey);
      prewarmedRef.current.entries.set(entryKey, now + PREWARM_TTL_MS);
      while (prewarmedRef.current.entries.size > PREWARM_MAX_ENTRIES) {
        const oldest = prewarmedRef.current.entries.keys().next().value;
        if (oldest === undefined) break;
        prewarmedRef.current.entries.delete(oldest);
      }
      return true;
    },
    [revision.token],
  );

  const prewarmNode = useCallback(
    (target: GraphNode) => {
      if (!active || !convex?.prewarmQuery || !revision.settled) return;
      if (claimPrewarm(`node:${target.key}:${target.via ?? ""}`)) {
        convex.prewarmQuery({
          query: api.ideaGraph.node,
          args: { key: target.key, via: target.via },
          extendSubscriptionFor: PREWARM_TTL_MS,
        });
      }
      if (
        revision.usable &&
        revision.token !== null &&
        revision.token !== undefined
      ) {
        const key = JSON.stringify([target.key, target.via ?? null, null]);
        if (
          !snapshots.get(key) &&
          claimPrewarm(`graph:${target.key}:${target.via ?? ""}`)
        ) {
          convex.prewarmQuery({
            query: api.discoveryRevision.graph,
            args: {
              session: sessionId,
              revision: revision.token,
              centre: target.key,
              centreVia: target.via,
            },
            extendSubscriptionFor: PREWARM_TTL_MS,
          });
        }
      }
    },
    [
      active,
      convex,
      revision.settled,
      revision.usable,
      revision.token,
      snapshots,
      sessionId,
      claimPrewarm,
    ],
  );

  const warmedLeavesRef = useRef<{
    revision: string | null | undefined;
    snapGen: number;
    detailGen: number;
    neighbourGen: number;
    inFlight: Set<string>;
  }>({
    revision: undefined,
    snapGen: -1,
    detailGen: -1,
    neighbourGen: -1,
    inFlight: new Set(),
  });

  useEffect(() => {
    const settledGraph = snapshot ?? live;
    if (!active || !settledGraph || !revision.settled) return;
    const leaves = settledGraph.nodes
      .filter((node) => node.key !== settledGraph.centre)
      .sort((a, b) => a.hop - b.hop)
      .slice(0, MAX_WARM_LEAVES);

    if (convex?.prewarmQuery) {
      for (const node of leaves.filter((n) => n.hop === 1).slice(0, 6)) {
        if (claimPrewarm(`node:${node.key}:${node.via ?? ""}`)) {
          convex.prewarmQuery({
            query: api.ideaGraph.node,
            args: { key: node.key, via: node.via },
            extendSubscriptionFor: PREWARM_TTL_MS,
          });
        }
        if (
          revision.usable &&
          revision.token !== null &&
          revision.token !== undefined
        ) {
          const snapKey = JSON.stringify([node.key, node.via ?? null, null]);
          if (
            !snapshots.get(snapKey) &&
            claimPrewarm(`graph:${node.key}:${node.via ?? ""}`)
          ) {
            convex.prewarmQuery({
              query: api.discoveryRevision.graph,
              args: {
                session: sessionId,
                revision: revision.token,
                centre: node.key,
                centreVia: node.via,
              },
              extendSubscriptionFor: PREWARM_TTL_MS,
            });
          }
        }
      }
    }

    const readyGraph =
      snapshot ?? (complete?.request === ticket ? complete.graph : undefined);
    if (
      !readyGraph ||
      !warmLeaves ||
      !revision.usable ||
      revision.token === null ||
      revision.token === undefined ||
      pinned
    ) {
      return;
    }

    const readyLeaves = readyGraph.nodes
      .filter((node) => node.key !== readyGraph.centre)
      .sort((a, b) => a.hop - b.hop)
      .slice(0, MAX_WARM_LEAVES);

    const snapGen = snapshots.generation;
    const detailGen = details.generation;
    const neighbourGen = neighbours.generation;
    const expectedRevision = revision.token;
    if (
      warmedLeavesRef.current.revision !== expectedRevision ||
      warmedLeavesRef.current.snapGen !== snapGen ||
      warmedLeavesRef.current.detailGen !== detailGen ||
      warmedLeavesRef.current.neighbourGen !== neighbourGen
    ) {
      warmedLeavesRef.current = {
        revision: expectedRevision,
        snapGen,
        detailGen,
        neighbourGen,
        inFlight: new Set(),
      };
    }

    const uncached = readyLeaves.filter((node) => {
      const snapKey = JSON.stringify([node.key, node.via ?? null, null]);
      const detKey = detailCacheKey(node.key, node.via);
      if (snapshots.get(snapKey) && details.get(detKey)) return false;
      return !warmedLeavesRef.current.inFlight.has(detKey);
    });
    if (uncached.length === 0) return;

    let cancelled = false;
    const generationsValid = () =>
      snapshots.generation === snapGen &&
      details.generation === detailGen &&
      neighbours.generation === neighbourGen;

    void (async () => {
      for (let i = 0; i < uncached.length; i += WARM_BATCH_SIZE) {
        if (cancelled || !generationsValid()) return;
        const batch = uncached.slice(i, i + WARM_BATCH_SIZE);
        const batchKeys = batch.map((node) =>
          detailCacheKey(node.key, node.via),
        );
        for (const key of batchKeys) {
          warmedLeavesRef.current.inFlight.add(key);
        }
        try {
          const warmed = await warmLeaves({
            targets: batch.map((node) => ({ key: node.key, via: node.via })),
          });
          if (!generationsValid()) return;
          let storedAny = false;
          for (const item of warmed) {
            if (item.revision !== expectedRevision) continue;
            const snapKey = JSON.stringify([item.key, item.via ?? null, null]);
            snapshots.set(snapKey, item.graph, snapGen);
            details.set(
              detailCacheKey(item.key, item.via),
              item.detail,
              detailGen,
            );
            const itemCentre = item.graph.nodes.find(
              (node) => node.key === item.key,
            );
            neighbours.set(
              `${item.key}:${item.via ?? ""}:${JSON.stringify(itemCentre)}`,
              item.hints,
              neighbourGen,
            );
            storedAny = true;
          }
          if (storedAny && mounted.current) {
            setArmedTick((tick) => tick + 1);
          }
        } catch {
        } finally {
          for (const key of batchKeys) {
            warmedLeavesRef.current.inFlight.delete(key);
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    active,
    snapshot,
    live,
    complete,
    ticket,
    convex,
    revision.settled,
    revision.usable,
    revision.token,
    sessionId,
    snapshots,
    details,
    neighbours,
    warmLeaves,
    pinned,
    claimPrewarm,
  ]);

  function open(
    key: string,
    via = viaOf(key),
    mode: "push" | "back" | "forward" = "push",
  ) {
    const currentKey = centre ?? graphCentre;
    const currentVia = centre ? centreVia : graphCentreVia;
    if (mode === "push") {
      if (currentKey && (currentKey !== key || currentVia !== via)) {
        setHistory((prev) => [
          ...prev.slice(-29),
          { key: currentKey, via: currentVia },
        ]);
        setForwardHistory([]);
      }
    } else if (mode === "back") {
      setHistory((prev) => prev.slice(0, -1));
      if (currentKey) {
        setForwardHistory((prev) => [
          ...prev.slice(-29),
          { key: currentKey, via: currentVia },
        ]);
      }
    } else if (mode === "forward") {
      setForwardHistory((prev) => prev.slice(0, -1));
      if (currentKey) {
        setHistory((prev) => [
          ...prev.slice(-29),
          { key: currentKey, via: currentVia },
        ]);
      }
    }
    setNavigation((current) => current + 1);
    setCentre(key);
    setCentreVia(via);
    setPinned(undefined);
    setSavedEpoch(null);
    setPanel({ kind: "node" });
    setFocusKey(key);
    setSaved(false);
    setMissingNotice(false);
  }

  // Taller than wide on a phone, so the ring has room for its labels
  const height = Math.round(
    stageWidth < 520
      ? Math.min(560, Math.max(440, stageWidth * 1.35))
      : Math.min(680, Math.max(440, stageWidth * 0.9)),
  );
  const panelOpen = panel.kind !== "closed";
  // The map's own keys act on the focused idea; this only lists them in `?`
  useShortcuts({}, active && Boolean(graph?.nodes.length), {
    help: {
      group: "Notes map",
      keys: [
        ["← ↑ ↓ →", "Move between ideas, once the map has focus"],
        ["Enter", "Open the idea"],
        ["Space", "Show why it connects"],
        ["Esc", "Close the panel"],
      ],
    },
  });

  const Frame = embedded ? "div" : "main";
  const cachedDetail =
    openKey && revision.usable
      ? details.get(detailCacheKey(openKey, openVia))
      : undefined;

  return (
    <Frame
      id={embedded ? undefined : "main-content"}
      tabIndex={embedded ? undefined : -1}
      className="mx-auto w-full max-w-[1180px] px-5 pb-10 pt-[clamp(0.75rem,3svh,2rem)] md:px-10"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape" && panelOpen) {
          setPanel({ kind: "closed" });
          setFocusKey(null);
        }
      }}
    >
      <h1 tabIndex={-1} className="sr-only outline-none">
        Your notes
      </h1>
      <div className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-3">
        {graph && graph.nodes.length > 0 && (
          <div
            className="flex shrink-0 items-center gap-1"
            role="group"
            aria-label="Idea history"
          >
            <button
              type="button"
              aria-label="Previous idea"
              disabled={history.length === 0}
              onClick={() => {
                const prev = history.at(-1);
                if (prev) open(prev.key, prev.via, "back");
              }}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[var(--reader-border-strong)] text-[var(--reader-fg-soft)] transition-colors hover:bg-[var(--reader-chip)] hover:text-[var(--reader-fg)] disabled:opacity-35"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Next idea"
              disabled={forwardHistory.length === 0}
              onClick={() => {
                const next = forwardHistory.at(-1);
                if (next) open(next.key, next.via, "forward");
              }}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[var(--reader-border-strong)] text-[var(--reader-fg-soft)] transition-colors hover:bg-[var(--reader-chip)] hover:text-[var(--reader-fg)] disabled:opacity-35"
            >
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
        <Search onPick={open} active={active} />
        <div className="ml-auto">{toggle}</div>
      </div>

      {missingNotice && (
        <p
          role="status"
          className="mb-3 text-[13px] text-[var(--reader-muted)]"
        >
          That idea is no longer on your map.
        </p>
      )}

      {graph === undefined && (
        <Skeleton label="Loading your ideas">
          <SkeletonBar className="h-[min(60dvh,560px)] min-h-[440px] w-full" />
        </Skeleton>
      )}

      {graph && graph.nodes.length === 0 && (
        <div className="py-16 text-center">
          <p className="text-sm text-[var(--reader-muted)]">
            No notes yet. Highlight text while reading and write a note; it
            becomes the first idea on your map.
          </p>
        </div>
      )}

      {graph && graph.nodes.length > 0 && (
        <div
          className={
            panelOpen
              ? "grid gap-7 md:grid-cols-[minmax(0,1fr)_380px]"
              : "grid gap-7"
          }
        >
          <div
            ref={stageRef}
            className="notes-graph-stage min-w-0"
            data-armed={armedTick > 0 ? armedTick : undefined}
          >
            <div style={{ minHeight: height }}>
              <IdeaGraphView
                graph={graph}
                width={stageWidth}
                height={height}
                edgeId={panel.kind === "edge" ? panel.edgeId : null}
                addedKey={addedKey}
                focusKey={focusKey}
                onOpen={open}
                onPrewarm={prewarmNode}
                onEdge={(e) => setPanel({ kind: "edge", edgeId: e.id })}
                onEscape={() => undefined}
              />
            </div>
            <div className="min-h-[1.75rem]">
              <IdeaGraphLegend
                kinds={[...new Set(graph.nodes.map((n) => n.kind))]}
              />
            </div>
            <p
              id="idea-graph-hint"
              className="mt-2 text-[12.5px] text-[var(--reader-muted)]"
            >
              {graph.nodes.length === 1
                ? "Nothing else connects to this yet. Write a note beside it and the map starts here. "
                : ""}
              Arrow keys move between ideas, Enter opens one, Space shows why it
              connects, Esc closes the panel.
            </p>
          </div>

          {panelOpen && openKey && (
            <aside
              aria-label="Selected idea"
              className="notes-detail-aside min-w-0 border-t border-[var(--reader-border)] pt-5 md:border-l md:border-t-0 md:pl-6 md:pt-[18px]"
            >
              {saved && (
                <p
                  role="status"
                  className="mb-3 text-[13px] text-[var(--reader-fg-soft)]"
                >
                  Saved. Your note is on the map.
                </p>
              )}
              {panel.kind === "node" && (
                <div
                  key={`${openKey}:${openVia ?? ""}`}
                  className="idea-panel-arrive"
                >
                  <NodePanel
                    nodeKey={openKey}
                    via={openVia}
                    fallbackNode={nodeByKey.get(openKey)}
                    cachedDetail={cachedDetail}
                    onDetailLoaded={onDetailLoaded}
                    onWrite={(prompt) => {
                      setSaved(false);
                      setPanel({ kind: "compose", prompt });
                    }}
                  />
                </div>
              )}
              {panel.kind === "compose" && (
                <Composer
                  key={`${openKey}:${panel.prompt ?? ""}`}
                  fromKey={openKey}
                  fromLabel={labels.get(openKey) ?? "this idea"}
                  prompt={panel.prompt}
                  onCancel={() => setPanel({ kind: "node" })}
                  onSaved={(key) => {
                    if (!mounted.current) return;
                    invalidateTopicSearchCache();
                    neighbours.forScope(null);
                    details.forScope(null);
                    setSavedEpoch(
                      revision.token !== null && revision.token !== undefined
                        ? { token: revision.token }
                        : null,
                    );
                    setAddedKey(key);
                    setPinned(key);
                    setSaved(true);
                    setPanel({ kind: "node" });
                  }}
                />
              )}
              {panel.kind === "edge" && edge && (
                <EdgePanel edge={edge} labels={labels} viaOf={viaOf} />
              )}
            </aside>
          )}
        </div>
      )}
    </Frame>
  );
}

function Search({
  onPick,
  active,
}: {
  onPick: (key: string, via?: string) => void;
  active: boolean;
}) {
  const [text, setText] = useState("");
  const [term, setTerm] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const listboxId = useId();
  useEffect(() => {
    const timer = window.setTimeout(
      () => setTerm(text.trim()),
      SEARCH_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [text]);
  const inputRef = useRef<HTMLInputElement>(null);
  useShortcuts({ "/": () => inputRef.current?.focus() }, active, {
    help: { group: "Notes map", keys: [["/", "Search your ideas"]] },
  });
  const hits = useQuery(
    api.ideaGraph.search,
    term.length >= 2 ? { query: term } : "skip",
  );
  const current = text.trim() === term;
  const listOpen = current && term.length >= 2 && hits !== undefined;
  const hasOptions = listOpen && hits.length > 0;
  const clampedIndex = hasOptions ? Math.min(activeIndex, hits.length - 1) : -1;
  const pick = (key: string, via?: string) => {
    setText("");
    setTerm("");
    setActiveIndex(0);
    onPick(key, via);
  };
  return (
    <div className="relative w-full max-w-[520px] flex-1">
      <input
        ref={inputRef}
        type="search"
        aria-keyshortcuts="/"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={hasOptions}
        aria-controls={hasOptions ? listboxId : undefined}
        aria-activedescendant={
          hasOptions && clampedIndex >= 0
            ? `${listboxId}-option-${clampedIndex}`
            : undefined
        }
        aria-label="Search your ideas"
        placeholder="What are you thinking about?"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setActiveIndex(0);
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "ArrowDown" && hasOptions) {
            event.preventDefault();
            setActiveIndex((index) => (index + 1) % hits.length);
            return;
          }
          if (event.key === "ArrowUp" && hasOptions) {
            event.preventDefault();
            setActiveIndex((index) => (index - 1 + hits.length) % hits.length);
            return;
          }
          if (event.key === "Enter" && hasOptions) {
            event.preventDefault();
            const chosen = hits[clampedIndex] ?? hits[0];
            if (chosen) pick(chosen.key, chosen.via);
            return;
          }
          if (event.key === "Escape") {
            if (text) {
              event.stopPropagation();
              setText("");
              setActiveIndex(0);
            } else event.currentTarget.blur();
          }
        }}
        className="w-full rounded-lg border border-[var(--reader-border-strong)] bg-transparent px-3.5 py-2.5 text-[14.5px] text-[var(--reader-fg)] placeholder:text-[var(--reader-muted)] focus:outline-none focus-visible:border-[var(--reader-focus)]"
      />
      <Keycap className="absolute right-3 top-1/2 -translate-y-1/2">/</Keycap>
      {listOpen && hits.length === 0 && (
        <p
          role="status"
          className="absolute z-10 mt-1 w-full rounded-lg border border-[var(--reader-border-strong)] bg-[var(--reader-surface)] px-3.5 py-2 text-[13.5px] text-[var(--reader-muted)] shadow-sm"
        >
          Nothing matches “{term}”.
        </p>
      )}
      {hasOptions && (
        <div
          id={listboxId}
          role="listbox"
          aria-label="Matching ideas"
          className="absolute z-10 mt-1 max-h-72 w-full overflow-auto overscroll-contain rounded-lg border border-[var(--reader-border-strong)] bg-[var(--reader-surface)] py-1 shadow-sm"
        >
          {hits.map((hit, index) => (
            <div
              key={hit.key}
              id={`${listboxId}-option-${index}`}
              role="option"
              aria-selected={index === clampedIndex}
              onMouseEnter={() => setActiveIndex(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(hit.key, hit.via)}
              className={`block w-full cursor-pointer px-3.5 py-2 text-left text-[14px] text-[var(--reader-fg)] ${index === clampedIndex ? "bg-[var(--reader-chip)]" : "hover:bg-[var(--reader-chip)]"}`}
            >
              <span className="mr-2 text-[11.5px] uppercase tracking-[0.06em] text-[var(--reader-muted)]">
                {KIND_LABELS[hit.kind as NodeKind]}
              </span>
              {hit.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
