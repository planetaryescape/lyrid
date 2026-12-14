const RUN_WORDS = 5;
const SHARED_RUNS = 0.95;
const MAX_COMPARED_CHARS = 400_000;

function wordRuns(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  const runs = new Set<string>();
  for (let i = 0; i + RUN_WORDS <= words.length; i++)
    runs.add(words.slice(i, i + RUN_WORDS).join(" "));
  return runs;
}

export function nearlyEqual(a: string, b: string): boolean {
  if (a === b) return true;
  const longer = Math.max(a.length, b.length);
  if (longer > MAX_COMPARED_CHARS) return false;
  if (Math.min(a.length, b.length) < longer * 0.8) return false;
  const left = wordRuns(a);
  const right = wordRuns(b);
  const most = Math.max(left.size, right.size);
  if (!most) return false;
  let shared = 0;
  for (const run of left) if (right.has(run)) shared++;
  return shared / most >= SHARED_RUNS;
}
