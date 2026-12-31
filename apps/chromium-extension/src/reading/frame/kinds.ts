import type { AnswerMode, ReadingSummary } from "@lyrid/capture/reading";

export type KindFamily = "pushback" | "support" | "connection";

export interface KindInfo {
  name: string;
  family: KindFamily;
  color: string;
  prompt: string;
}

const PROMPTS = [
  "Where do you land on this?",
  "Add your thoughts…",
  "Write your reflection…",
] as const;

const RAW_KINDS: Record<
  string,
  readonly [string, KindFamily, string, 0 | 1 | 2]
> = {
  tension: ["tension", "pushback", "tension", 0],
  fallacy: ["fallacy", "pushback", "fallacy", 0],
  assumption: ["assumption", "pushback", "assumption", 0],
  unsupported: ["unsupported", "pushback", "unsupported", 0],
  other_explanation: ["other explanation", "pushback", "other-explanation", 0],
  strong_point: ["strong point", "support", "strong-point", 1],
  crux: ["crux", "support", "crux", 1],
  cross_reference: ["connection", "connection", "connection", 1],
  context: ["context", "connection", "context", 1],
  question: ["question", "connection", "question", 2],
};

export function kindOf(type: string): KindInfo | undefined {
  if (!Object.hasOwn(RAW_KINDS, type)) return undefined;
  const entry = RAW_KINDS[type];
  if (!entry) return undefined;
  return {
    name: entry[0],
    family: entry[1],
    color: `var(--kind-${entry[2]})`,
    prompt: PROMPTS[entry[3]],
  };
}

export function kindLabel(
  type: string,
  detail: { fallacyName?: string | null; hasReadUrl?: boolean } = {},
): { name: string; family: string } {
  const kind = kindOf(type);
  if (!kind) return { name: "note", family: "" };
  const name =
    type === "fallacy" && detail.fallacyName
      ? `${kind.name} · ${detail.fallacyName}`
      : kind.name;
  if (type === "cross_reference") {
    return {
      name,
      family: detail.hasReadUrl ? "in your library" : "in your notes",
    };
  }
  return { name, family: type === "question" ? "for you" : kind.family };
}

export const capitalize = (text: string) =>
  text ? text[0]!.toUpperCase() + text.slice(1) : text;

export const plainNote = (text: string) =>
  text
    .replace(/\[([^\]\n]+)\]\([^)\s]+\)/g, "$1")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

export function senseOf(answer: string) {
  const [paragraph = ""] = answer.trim().split(/\n{2,}/);
  const plain = plainNote(
    paragraph.replace(/\s*\[?¶\s?\d+(?:\s*[–-]\s*\d+)?\]?/g, ""),
  );
  const [first] = new Intl.Segmenter("en", { granularity: "sentence" }).segment(
    plain,
  );
  return first?.segment.trim() ?? plain;
}

const MODE_LABELS: Record<AnswerMode, string> = {
  explain: "Explain",
  simplify: "Simplify",
  define: "Define",
  ask: "Ask",
  article: "Article",
};

export const answerModeLabel = (mode: AnswerMode) => MODE_LABELS[mode];

export const IDEA_ROLES: Record<
  ReadingSummary["ideas"][number]["role"],
  string
> = {
  premise: "Premise",
  evidence: "Evidence",
  claim: "Claim",
  counterpoint: "Counterpoint",
  conclusion: "Conclusion",
};

export const LINK_RELATIONS: Record<
  ReadingSummary["links"][number]["relation"],
  string
> = {
  leads_to: "leads to",
  supports: "supports",
  illustrates: "illustrates",
  contrasts: "contrasts with",
};

export function starterQuestions(summary: ReadingSummary): string[] {
  if (summary.status !== "ready" || summary.ideas.length === 0) return [];
  const t = [
    (s: string) => `How does the author support "${s}"?`,
    (s: string) => `What is the strongest objection to "${s}"?`,
    (s: string) => `How does "${s}" connect to the main point?`,
  ];
  const fb = [
    "What unstated assumption does this argument depend on?",
    "What evidence is missing from this article?",
    "Where is the main tension in this piece?",
  ];
  return [0, 1, 2].map((i) => {
    const idea = summary.ideas[i];
    return idea ? t[i]!(idea.label) : fb[i]!;
  });
}

export function formatWhen(timestamp: number): string {
  const m = Math.round((Date.now() - timestamp) / 60_000);
  if (m < 1) return "Just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr ago`;
  return new Date(timestamp).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year:
      new Date(timestamp).getFullYear() === new Date().getFullYear()
        ? undefined
        : "numeric",
  });
}
