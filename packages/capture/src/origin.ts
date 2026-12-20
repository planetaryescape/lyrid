/**
 * The origin of a reader, as the extension will store it. A reader is one
 * HTTPS origin, or loopback HTTP while testing. No path, query, fragment or
 * credentials, so a token can only ever go to the reader itself.
 */
export function parseReaderOrigin(value: string): string | null {
  try {
    if (!/^https?:\/\/[^\s\\/?#@%]+\/?$/i.test(value)) return null;
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      url.port === "0" ||
      url.hostname.includes("*")
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export function readerAddress(input: string): string | null {
  const text = input.trim();
  const origin = parseReaderOrigin(
    text.includes("://") ? text : `https://${text}`,
  );
  if (!origin) return null;
  const { hostname } = new URL(origin);
  if (hostname.endsWith(".convex.cloud") || hostname.endsWith(".convex.site"))
    return null;
  if (
    !text.includes("://") &&
    !hostname.includes(".") &&
    !hostname.includes(":") &&
    hostname !== "localhost"
  )
    return null;
  return origin;
}
