type Branch = {
  next: Map<number, Branch>;
  fallback?: Branch;
  matches: string[];
};

function branch(): Branch {
  return { next: new Map(), matches: [] };
}

export function matches(text: string, needles: Iterable<string>) {
  const root = branch();
  const found = new Map<string, number[]>();
  for (const needle of needles) {
    if (!needle || found.has(needle)) continue;
    found.set(needle, []);
    let node = root;
    for (let i = 0; i < Math.min(20, needle.length); i++) {
      const code = needle.charCodeAt(i);
      let child = node.next.get(code);
      if (!child) {
        child = branch();
        node.next.set(code, child);
      }
      node = child;
    }
    node.matches.push(needle);
  }
  if (!found.size) return found;
  const queue = [...root.next.values()];
  for (const parent of queue) {
    for (const [code, node] of parent.next) {
      let fallback = parent.fallback;
      while (fallback && !fallback.next.has(code)) fallback = fallback.fallback;
      node.fallback = (fallback ?? root).next.get(code) ?? root;
      node.matches.push(...node.fallback.matches);
      queue.push(node);
    }
  }
  let node = root;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    while (node !== root && !node.next.has(code)) node = node.fallback ?? root;
    node = node.next.get(code) ?? root;
    for (const needle of node.matches) {
      const start = i + 1 - Math.min(20, needle.length);
      if (text.startsWith(needle, start)) found.get(needle)?.push(start);
    }
  }
  return found;
}
