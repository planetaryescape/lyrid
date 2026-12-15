"use client";
import { useCallback, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { NotesGraph } from "@/components/notes-graph";
import { NotesList } from "@/components/notes-list";
import { useShortcuts } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

type View = "map" | "list";

export default function NotesPage() {
  const [view, setView] = useState<View>("map");
  const [listMounted, setListMounted] = useState(false);
  const pendingViewRef = useRef<View>("map");
  const switchSeqRef = useRef(0);
  const mapPanelRef = useRef<HTMLDivElement>(null);
  const listHeadingRef = useRef<HTMLHeadingElement>(null);

  const switchView = useCallback((next: View) => {
    if (next === pendingViewRef.current) return;
    pendingViewRef.current = next;
    const seq = ++switchSeqRef.current;
    const commit = () => {
      if (next === "list") setListMounted(true);
      setView(next);
    };
    const focusTarget = () => {
      if (switchSeqRef.current !== seq) return;
      if (next === "list") listHeadingRef.current?.focus();
      else {
        const mapHeading =
          mapPanelRef.current?.querySelector<HTMLElement>("h1");
        if (mapHeading) mapHeading.focus();
        else mapPanelRef.current?.focus();
      }
    };
    if (
      typeof document !== "undefined" &&
      "startViewTransition" in document &&
      typeof document.startViewTransition === "function"
    ) {
      const transition = document.startViewTransition(() => {
        flushSync(commit);
      });
      void transition.updateCallbackDone.catch(() => {}).then(focusTarget);
    } else {
      flushSync(commit);
      focusTarget();
    }
  }, []);

  useShortcuts(
    { "[": () => switchView("map"), "]": () => switchView("list") },
    true,
    {
      help: {
        group: "Notes",
        keys: [
          ["[", "Map view"],
          ["]", "List view"],
        ],
      },
    },
  );
  const toggle = <ViewToggle view={view} onChange={switchView} />;
  return (
    <main
      id="main-content"
      tabIndex={-1}
      aria-label="Your notes"
      className="relative outline-none"
    >
      <div
        ref={mapPanelRef}
        tabIndex={-1}
        aria-hidden={view !== "map"}
        {...(view !== "map" ? { inert: true } : {})}
        className={cn("outline-none", view !== "map" && "notes-view-inactive")}
      >
        <NotesGraph toggle={toggle} embedded active={view === "map"} />
      </div>
      {listMounted && (
        <div
          aria-hidden={view !== "list"}
          {...(view !== "list" ? { inert: true } : {})}
          className={cn(
            "mx-auto w-full max-w-[1180px] px-5 md:px-10 pt-[clamp(0.75rem,4vh,3rem)] pb-10",
            view !== "list" && "notes-view-inactive",
          )}
        >
          <div className="max-w-[680px]">
            <div className="mb-8 flex items-center justify-between gap-4">
              <h1
                ref={listHeadingRef}
                tabIndex={-1}
                className="notes-heading-balance font-serif font-light tracking-tight text-[clamp(2rem,4vw,3.5rem)] leading-tight outline-none"
              >
                Your notes
              </h1>
              {toggle}
            </div>
            <NotesList active={view === "list"} />
          </div>
        </div>
      )}
    </main>
  );
}

function ViewToggle({
  view,
  onChange,
}: {
  view: View;
  onChange: (view: View) => void;
}) {
  const option = (value: View, label: string) => (
    <button
      type="button"
      aria-pressed={view === value}
      onClick={() => onChange(value)}
      className={
        view === value
          ? "font-medium text-[var(--reader-fg)]"
          : "text-[var(--reader-fg-soft)] hover:text-[var(--reader-fg)]"
      }
    >
      {label}
    </button>
  );
  return (
    <div
      role="group"
      aria-label="Notes view"
      className="flex items-center gap-2 text-[13.5px]"
    >
      {option("map", "Map")}
      <span aria-hidden="true" className="text-[var(--reader-muted)]">
        ·
      </span>
      {option("list", "List")}
    </div>
  );
}
