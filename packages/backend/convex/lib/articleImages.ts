export const MAX_ARTICLE_IMAGES = 80;

const IMAGE_TAG = /<img(?=[\s/])((?:[^"'>]|"[^"]*"|'[^']*')*)>/gi;
const SOURCE = /(?:^|[\s"'/])src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const AMPERSAND = /&(?:amp|#38|#x26);/gi;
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

export function articleImageUrls(html: string): string[] {
  const urls = new Set<string>();
  for (const [, attributes] of html.matchAll(IMAGE_TAG)) {
    const found = SOURCE.exec(attributes ?? "");
    const source = found?.[1] ?? found?.[2] ?? found?.[3];
    const url = source && publicImageUrl(source.replace(AMPERSAND, "&"));
    if (url) urls.add(url);
    if (urls.size === MAX_ARTICLE_IMAGES) break;
  }
  return [...urls];
}
