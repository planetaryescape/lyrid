export const paths = {
  caret: "m6 9 6 6 6-6",
  back: "m15 18-6-6 6-6",
  more: "M12 12h.01 M19 12h.01 M5 12h.01",
  define:
    "M12 7v14 M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z",
  explain:
    "M9 18h6 M10 22h4 M15 14c.2-1 .7-1.7 1.5-2.5a6 6 0 1 0-9 0C8.3 12.3 8.8 13 9 14",
  ask: "M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7A8.38 8.38 0 0 1 4 11.5a8.5 8.5 0 0 1 17 0Z",
  simplify: "M3 6h18 M3 12h12 M3 18h8",
  underline: "M6 4v6a6 6 0 0 0 12 0V4 M4 20h16",
  link: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71 M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
  remove:
    "M3 6h18 M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2 M10 11v6 M14 11v6",

  close: "M18 6 6 18 M6 6l12 12",
  open: "M7 7h10v10 M7 17 17 7",
  undo: "M9 14 4 9l5-5 M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11",
  mark: "m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2Z m-10-11 2 2 4-4",
  highlight:
    "m9 11-6 6v3h9l3-3 M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4",
  note: "M13 21h8 M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z",
  library: "m16 6 4 14 M12 6v14 M8 8v12 M4 4v16",
  check: "M20 6 9 17l-5-5",
  wait: "M21 12a9 9 0 1 1-6.219-8.56",
};

export const css = `
:host { all: initial; }
* { box-sizing: border-box; }
.card {
  color-scheme: light;
  --paper: #fcfaf6;
  --ink: #231f1b;
  --soft: #665e55;
  --rule: #2d211b22;
  --wash: #412c190e;
  --accent: #365bb0;
  --mark: #fae6ac;
  font: 400 14px/1.5 "Lyrid Sans", system-ui, sans-serif;
  color: var(--ink);
  background: var(--paper);
  border: 1px solid var(--rule);
  border-radius: 17px;
  box-shadow: 0 2px 5px #21150712, 0 14px 45px -8px #21150752;
  padding: 12px 19px 17px;
  overflow-wrap: anywhere;
  max-height: calc(100dvh - 32px);
  overflow: auto;
  overscroll-behavior: contain;
  direction: ltr;
  text-align: left;
  letter-spacing: normal;
  animation: rise 165ms ease-out;
}
.card.dark {
    color-scheme: dark;
    --paper: #201e1c;
    --ink: #f8f4ed;
    --soft: #c6bdb2;
    --rule: #fbefd830;
    --wash: #fff4db14;
    --accent: #abc1ff;
    --mark: #60481e;
    box-shadow: 0 16px 48px #0008;
  }
.head, .label, .actions, button { display: flex; align-items: center; }
.head { justify-content: space-between; border-bottom: 1px solid var(--rule); padding-bottom: 9px; gap: 6px; }
.brand { margin-right: auto; font: 400 18px/1 "Lyrid Serif", Georgia, serif; letter-spacing: -.4px; padding-top: 3px; }
.label { margin: 15px 0 7px; gap: 6px; font-size: 13px; line-height: 1.3; font-weight: 500; color: var(--soft); }
.label svg { color: var(--accent); }
.title, .quote, .byline, .detail { margin: 0; }
.title, .quote, .byline { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; }
.title { font: 400 25px/1.17 "Lyrid Serif", Georgia, serif; letter-spacing: -.52px; text-wrap: pretty; }
.byline, .detail { color: var(--soft); margin-top: 5px; }
.byline { -webkit-line-clamp: 2; font-size: 13px; }
.quote { font: italic 400 18px/1.43 "Lyrid Serif", Georgia, serif; margin: 10px 0 4px; padding: 0 3px; -webkit-line-clamp: 4; }
.quote span { background-color: var(--mark); padding: 2px 3px 0; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
.actions { flex-wrap: wrap; gap: 6px; margin-top: 17px; }
button {
  gap: 6px;
  justify-content: center;
  background: none;
  color: var(--ink);
  border: 0;
  border-radius: 9px;
  padding: 8px 10px;
  min-height: 36px;
  font: inherit;
  font-weight: 500;
  font-size: 13px;
  cursor: pointer;
  line-height: 1.25;
}
button:hover { background: var(--wash); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
button[aria-disabled="true"] { cursor: wait; opacity: .6; }
button:active { transform: translateY(1px); }
svg { width: 16px; height: 16px; flex: none; }
.open { padding-inline: 16px; background: var(--ink); color: var(--paper); }
.open:hover { background: var(--soft); }
.library { min-height: 32px; width: 32px; padding: 6px; color: var(--soft); }
.close { color: var(--soft); padding: 6px; min-height: 32px; width: 32px; margin-right: -7px; }
.undo { margin-left: auto; color: var(--soft); }
.wait { animation: spin .95s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@keyframes rise { from { opacity: 0; transform: translateY(5px); } }
@media (prefers-reduced-motion: reduce) { .card, .wait { animation: none; } }
@media (forced-colors: active) { button, .card { border: 1px solid ButtonText; } }
@media print { .card { display: none; } }
`;

export function icon(name: keyof typeof paths) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.9");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  if (name === "wait") svg.classList.add(name);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}

export function loadFonts() {
  for (const [family, file, style] of [
    ["Lyrid Serif", "newsreader", "normal"],
    ["Lyrid Serif", "newsreader-italic", "italic"],
    ["Lyrid Sans", "dm-sans", "normal"],
  ] as const) {
    const url = chrome.runtime.getURL(`${file}.woff2`);
    const face = new FontFace(family, `url("${url}")`, {
      style,
      weight: family === "Lyrid Sans" ? "400 500" : "400",
      display: "swap",
    });
    document.fonts.add(face);
  }
}

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
