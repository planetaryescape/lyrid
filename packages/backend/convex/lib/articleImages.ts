export const MAX_ARTICLE_IMAGES = 80;

const IMAGE_TAG = /<img(?=[\s/])((?:[^"'>]|"[^"]*"|'[^']*')*)>/gi;
const ATTRIBUTE =
  /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const REFERENCE = /&(?:#(\d+)|#x([0-9a-f]+)|(amp|lt|gt|quot|apos));/gi;
const NAMED = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);
const PRIVATE_HOST =
  /^(?:localhost|[\d.]+|\[.*\]|[^.]+|.*\.(?:local|localhost|internal|home\.arpa))$/i;

export function publicImageUrl(source: string): string | null {
  let url: URL;
  try {
    url = new URL(source.trim(), "https://relative.invalid");
  } catch {
    return null;
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    url.hostname === "relative.invalid" ||
    PRIVATE_HOST.test(url.hostname.replace(/\.$/, ""))
  )
    return null;
  url.protocol = "https:";
  url.hash = "";
  return url.href;
}

function sourceOf(attributes: string) {
  for (const [, name, double, single, bare] of attributes.matchAll(ATTRIBUTE))
    if (name?.toLowerCase() === "src") return double ?? single ?? bare;
  return undefined;
}

function withoutReferences(value: string) {
  return value.replace(
    REFERENCE,
    (whole, decimal?: string, hex?: string, name?: string) => {
      if (name) return NAMED.get(name.toLowerCase()) ?? whole;
      const code = decimal ? Number(decimal) : Number.parseInt(hex ?? "", 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    },
  );
}

export function articleImageUrls(html: string): string[] {
  const urls = new Set<string>();
  for (const [, attributes] of html.matchAll(IMAGE_TAG)) {
    const source = sourceOf(attributes ?? "");
    const url = source && publicImageUrl(withoutReferences(source));
    if (url) urls.add(url);
    if (urls.size === MAX_ARTICLE_IMAGES) break;
  }
  return [...urls];
}
