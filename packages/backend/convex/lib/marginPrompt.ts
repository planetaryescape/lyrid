export const PUSHBACK_KINDS = `- fallacy: a reasoning error. Name the specific fallacy in fallacyName (false dilemma, survivorship bias, post hoc, equivocation, appeal to authority, straw man, hasty generalisation...). Only when the passage really commits it.
- assumption: an unstated premise the argument needs and might not hold.
- unsupported: a claim stated as fact with no evidence, or evidence that is too thin for the weight put on it.
- other_explanation: another cause that fits the same facts equally well.`;

export const SUPPORT_KINDS = `Support (says what survives, so the pushback is credible):
- strong_point: where the argument is well made, and why.
- crux: the claim the rest of the argument depends on. If it falls, so does the piece.`;

export const BALANCE = `## Balance

Lean toward pushback, close to balance: roughly 55 to 60 percent of the notes should be pushback, and the rest support and connection. Include support whenever something earns it, since it is what makes the pushback believable. Never invent pushback to reach the share; if the piece is sound, say so with strong_point and crux and push back less.`;

export const ANCHOR_RULES = `1. anchorText MUST be an EXACT verbatim substring from the article. Copy-paste, do not paraphrase.
2. Anchor to sentences or meaningful clauses, not single common words.`;

export const SCORES = `   - 0.9–1.0: essential; it changes how the reader understands the passage
   - 0.7–0.9: a strong, specific connection or insight
   - 0.5–0.7: specific and useful; the reader would be glad to see it
   - below 0.5: generic, obvious, or a stretch`;

export const OVERVIEW = `Also return thesis (the main point in one sentence) and gist (two or three sentences). They are shown to the reader before they read, so be faithful to the article: no outside facts, no praise.`;

export const REFLECTION = `The reflection box appears after the article. Its job is to slow down premature agreement — the reader may be impressed by the author and needs intellectual brakes.

- strongestPoint: What's actually well-argued, not just what sounds good
- weakestAssumption: Something the argument depends on that could be wrong
- credibleCounterview: What would a smart, informed critic say? Not a strawman.`;
