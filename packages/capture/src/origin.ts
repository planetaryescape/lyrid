/**
 * The origin of a reader, as the extension will store it. A reader is one
 * HTTPS origin, or loopback HTTP while testing. No path, query, fragment or
 * credentials, so a token can only ever go to the reader itself.
 */
export function parseReaderOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    if (
      (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      url.hostname.includes("*")
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}
