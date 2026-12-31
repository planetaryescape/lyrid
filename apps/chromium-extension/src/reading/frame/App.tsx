import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { parseFrameHash } from "./bridge-client";
import { MarginView } from "./MarginView";
import { PanelView } from "./PanelView";
import { CloseBtn, ExtLink, Ic, InlineError, Skeleton } from "./ui";
import { useReadingSession } from "./use-reading-session";

export function App() {
  const { view, key } = parseFrameHash(window.location.hash);
  const ctrl = useReadingSession(view, key);
  const statusCardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = ctrl.surface.theme;
    document.documentElement.dataset.view = view;
    document.documentElement.dataset.layout = ctrl.surface.layout;
    document.documentElement.toggleAttribute("data-plate", ctrl.surface.plate);
  }, [ctrl.surface.layout, ctrl.surface.plate, ctrl.surface.theme, view]);

  useLayoutEffect(() => {
    if (view !== "margin" || (ctrl.gate.kind === "ready" && ctrl.reading))
      return;
    const el = statusCardRef.current;
    if (!el) {
      ctrl.postToPage({ type: "cards", rects: [], openTop: null });
      return;
    }
    const r = el.getBoundingClientRect();
    const openTop =
      ctrl.surface.layout === "gutter" ? Math.max(0, ctrl.statusTop) : 0;
    ctrl.postToPage({
      type: "cards",
      rects:
        r.width > 0 && r.height > 0
          ? [
              {
                left: Math.max(0, Math.floor(r.left - 8)),
                top: Math.max(0, Math.floor(r.top - 8)),
                width: Math.ceil(r.width + 16),
                height: Math.ceil(r.height + 16),
              },
            ]
          : [],
      openTop,
    });
  }, [
    ctrl.gate,
    ctrl.postToPage,
    ctrl.reading,
    ctrl.statusTop,
    ctrl.surface.layout,
    view,
  ]);

  const closePanel = () => {
    ctrl.postToPage({ type: "close" });
    ctrl.postToPage({ type: "returnFocus" });
  };

  const liveRegion = (
    <div
      className="sr-only"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {ctrl.announcement}
    </div>
  );

  const renderStatus = (label: string, body: ReactNode) => {
    const card = (
      <div
        ref={statusCardRef}
        className="card status-card"
        role="region"
        aria-label={label}
        data-hit-rect="true"
      >
        <div className="card-header">
          <span className="panel-wordmark">Lyrid</span>
          {view === "panel" && (
            <CloseBtn onClick={closePanel} label="Close panel" />
          )}
        </div>
        <div className="card-body">{body}</div>
      </div>
    );
    if (view === "panel") {
      return (
        <>
          {liveRegion}
          <aside className="panel-shell panel-shell-status">{card}</aside>
        </>
      );
    }
    const isGutter = ctrl.surface.layout === "gutter";
    return (
      <>
        {liveRegion}
        <div
          className={isGutter ? "margin-root" : "status-wrap"}
          style={
            isGutter
              ? {
                  minHeight: `${Math.max(
                    ctrl.surface.contentBottom,
                    ctrl.surface.viewportHeight,
                    ctrl.statusTop + 220,
                  )}px`,
                }
              : undefined
          }
        >
          {isGutter ? (
            <div
              className="status-wrap-gutter"
              style={{ top: `${Math.max(8, ctrl.statusTop)}px` }}
            >
              {card}
            </div>
          ) : (
            card
          )}
        </div>
      </>
    );
  };

  if (ctrl.gate.kind === "waiting" || ctrl.gate.kind === "loading") {
    return (
      <>
        {liveRegion}
        {view === "panel" ? (
          <aside className="panel-shell" aria-label="Lyrid reading panel">
            <header className="panel-header">
              <span className="panel-wordmark">Lyrid</span>
              <CloseBtn onClick={closePanel} label="Close panel" size={16} />
            </header>
            <div className="panel-loading" role="status">
              <Skeleton label="Loading reading tools" />
            </div>
          </aside>
        ) : null}
      </>
    );
  }

  if (ctrl.gate.kind === "needs_access") {
    return renderStatus(
      "Permission needed",
      <>
        <p className="status-message">{ctrl.gate.message}</p>
        <div className="status-actions">
          <button
            type="button"
            className="primary-btn"
            disabled={ctrl.gate.restoring}
            onClick={() => void ctrl.restoreAccess()}
          >
            {ctrl.gate.restoring ? "Checking access…" : "Allow access"}
          </button>
          <ExtLink href={ctrl.gate.accountUrl}>Open Lyrid account</ExtLink>
        </div>
      </>,
    );
  }

  if (ctrl.gate.kind === "inactive") {
    return renderStatus(
      "Lyrid inactive",
      <p className="status-message">{ctrl.gate.message}</p>,
    );
  }

  if (ctrl.gate.kind === "error" || !ctrl.reading) {
    if (ctrl.gate.kind !== "error" && view !== "panel") return liveRegion;
    return renderStatus(
      "Lyrid status",
      <>
        <InlineError
          message={
            ctrl.gate.kind === "error"
              ? ctrl.gate.message
              : "Loading article notes…"
          }
        />
        <div className="status-actions">
          <button type="button" className="quiet-btn" onClick={ctrl.retryLoad}>
            Try again
          </button>
          <ExtLink
            href={ctrl.gate.kind === "error" ? ctrl.gate.readUrl : undefined}
          >
            <span>Open in Lyrid</span>
            <Ic as={ArrowUpRight} size={12} />
          </ExtLink>
        </div>
      </>,
    );
  }

  return (
    <>
      {liveRegion}
      {view === "panel" ? (
        <PanelView
          session={ctrl.gate.session}
          reading={ctrl.reading}
          ctrl={ctrl}
        />
      ) : (
        <MarginView
          session={ctrl.gate.session}
          reading={ctrl.reading}
          ctrl={ctrl}
        />
      )}
    </>
  );
}
