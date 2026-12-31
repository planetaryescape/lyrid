import type {
  Anchor,
  MarkColor,
  PassageInput,
  ReadingMark,
} from "@lyrid/capture/reading";

export type View = "margin" | "panel";
export type PanelTab = "summary" | "ask" | "notes";
export type PassageAction = "explain" | "simplify" | "define" | "ask" | "note";

export type ReadingSession = {
  tabId?: number;
  articleId: string;
  origin: string;
  readUrl: string;
  token: string;
  title: string;
};

export type SessionRequest = { type: "readingSession"; key: string };
export type SessionReply =
  | { ok: true; session: ReadingSession }
  | { ok: false; message: string };

export type FrameKeyRequest = { type: "readingFrame"; view: View };
export type FrameKeyReply = { ok: true; key: string } | { ok: false };

export type RestoreAccessRequest = { type: "restoreReadingAccess" };
export type RestoreAccessReply =
  | { ok: true }
  | { ok: false; message: string; accountUrl: string };

export type Surface = {
  theme: "light" | "dark";
  layout: "gutter" | "popover";
  width: number;
  contentBottom: number;
  blocked: [top: number, bottom: number][];
  plate: boolean;
  viewportHeight: number;
};

export type AnchoredItem = {
  id: string;
  anchor: Anchor;
  look:
    | { kind: "mark"; mark: ReadingMark["kind"]; color: MarkColor }
    | { kind: "margin"; family: "pushback" | "support" | "connection" }
    | { kind: "note" }
    | { kind: "answer" };
};

export type LivePassage = {
  passage: PassageInput;
  sentence: string;
  top: number;
  markId?: string;
};

export type ToFrame =
  | { type: "surface"; surface: Surface }
  | { type: "placed"; tops: Record<string, number | null> }
  | { type: "open"; id: string }
  | { type: "start"; action: PassageAction; live: LivePassage }
  | { type: "showTab"; tab?: PanelTab }
  | { type: "refresh" }
  | { type: "escape" }
  | { type: "shown" }
  | { type: "hidden" };

export type Rect = { top: number; left: number; width: number; height: number };

export type ToPage =
  | { type: "ready" }
  | { type: "anchors"; items: AnchoredItem[] }
  | { type: "cards"; rects: Rect[]; openTop: number | null }
  | { type: "emphasise"; id: string | null }
  | { type: "reveal"; id: string }
  | { type: "revealParagraph"; opening: string }
  | { type: "openPanel"; tab: PanelTab }
  | { type: "close" }
  | { type: "returnFocus" }
  | { type: "writing"; unsaved: boolean };

export const HELLO = "lyrid-reading";
export type Hello = { type: typeof HELLO; key: string };
