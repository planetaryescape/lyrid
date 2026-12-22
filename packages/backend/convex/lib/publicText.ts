const PERSONAL_PARAMETER =
  /^(utm_.*|fbclid|gclid|msclkid|yclid|mc_.*|igshid|mkt_tok|_hs.*|ref_src|ref_url|.*(token|auth|session|secret|signature|jwt|email|password|api_?key).*|sig|key|uid|user|user_?id|subscriber.*)$/i;
const MAILING_LIST =
  /unsubscribe|opt[-_ ]?out|(manage|update|change|edit)[-_ ]?(your[-_ ]?)?(email[-_ ]?)?(subscription|preferences|profile|settings)|(email|subscription)[-_ ]?preferences|(view|read|open)[-_ ]?(it|this|online)?[-_ ]?(email)?[-_ ]?in[-_ ]?(your|a|the)?[-_ ]?browser|forward[-_ ]to[-_ ]a[-_ ]friend/i;
const MAIL_TRACKER =
  /^(clicks?|track|trk|email|mailer|e|url\d*)\.|(^|\.)(list-manage\d*|sendgrid|mailgun|mjt|convertkit-mail\d*|hubspotlinks|cmail\d+|createsend\d*|klclick\d*|beehiiv-mail)\.[a-z]+$/i;
const PIXEL =
  /(\/|_|-|\.)(open|opens|pixel|beacon|track|tracking)(\/|_|-|\.|\?|$)/i;
const KEEPS_LONG_IDS = /(^|\.)(google|figma|notion|spotify|apple)\.[a-z.]+$/i;

const opaque = (segment: string) =>
  segment.length >= 200 ||
  segment
    .split(/[-_.~=%]/)
    .some(
      (run) =>
        run.length >= 24 &&
        /\d/.test(run) &&
        /[a-z]/.test(run) &&
        /[A-Z]/.test(run),
    );

function webAddress(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.username = "";
  url.password = "";
  for (const name of [...url.searchParams.keys()])
    if (PERSONAL_PARAMETER.test(name)) url.searchParams.delete(name);
  return url;
}

export function publicAddress(raw: string): string | null {
  const url = webAddress(raw);
  if (!url || isTracker(url)) return null;
  url.hash = "";
  return url.href;
}

const isTracker = (url: URL) =>
  MAIL_TRACKER.test(url.hostname) ||
  (!KEEPS_LONG_IDS.test(url.hostname) && url.pathname.split("/").some(opaque));

const isPersonal = (url: URL) =>
  MAILING_LIST.test(url.pathname + url.search) || isTracker(url);

const decoded = (value: string) =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, "&");
const encoded = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

const mask = (found: string) => "•".repeat(found.length);

export function withoutAddresses(text: string, emails: readonly string[]) {
  let clean = text;
  for (const email of emails) {
    const literal = email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    clean = clean.replace(new RegExp(literal, "gi"), mask);
  }
  return clean;
}

const maskAddress = (address: string) => {
  const url = webAddress(address);
  const personal =
    !url ||
    isPersonal(url) ||
    url.searchParams.size !== new URL(address).searchParams.size;
  return personal ? mask(address) : address;
};
const WRITTEN_ADDRESS = /https?:\/\/[^\s<>"')\]]+/g;

export function publicPlainText(text: string, emails: readonly string[]) {
  return withoutAddresses(text.replace(WRITTEN_ADDRESS, maskAddress), emails);
}

const REMOVED =
  /<!--[\s\S]*?(?:-->|$)|<(script|style|svg|iframe|object|form|template|noscript|head)\b[\s\S]*?(?:<\/\1\s*>|$)/gi;
const TOKEN = /<(\/?)([a-z][^\s/>]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|[^<]+|</gi;
const ATTRIBUTE =
  /([^\s=/"'>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const PUBLIC_ATTRIBUTES = new Set([
  "id",
  "class",
  "alt",
  "title",
  "width",
  "height",
  "colspan",
  "rowspan",
  "start",
  "lang",
  "dir",
  "datetime",
]);

function attributesOf(source: string) {
  const found = new Map<string, string>();
  for (const [, name, double, single, bare] of source.matchAll(ATTRIBUTE)) {
    const key = name?.toLowerCase();
    if (key && !found.has(key))
      found.set(key, decoded(double ?? single ?? bare ?? ""));
  }
  return found;
}

function publicImage(attributes: Map<string, string>) {
  const src = attributes.get("src") ?? "";
  const tiny = ["width", "height"].some((name) =>
    /^[01](px)?$/.test(attributes.get(name) ?? ""),
  );
  if (tiny || !URL.canParse(src)) return null;
  const url = new URL(src);
  const web = url.protocol === "https:" || url.protocol === "http:";
  if (!web) return src.startsWith("data:image/") ? src : null;
  return PIXEL.test(url.pathname) || MAIL_TRACKER.test(url.hostname)
    ? null
    : src;
}

function publicLink(href: string, text: string) {
  if (href.startsWith("#")) return href;
  const url = webAddress(href);
  return !url || isPersonal(url) || MAILING_LIST.test(text) ? null : url.href;
}

const textUntilLinkEnds = (html: string, from: number) => {
  const end = html.slice(from).search(/<\/a\s*>/i);
  return html
    .slice(from, end < 0 ? from + 300 : from + end)
    .replace(/<[^>]*>/g, "");
};

export function publicHtml(source: string, emails: readonly string[]) {
  const html = source.replace(REMOVED, "");
  let linked = false;
  const clean = html.replace(
    TOKEN,
    (
      token: string,
      closing: string | undefined,
      rawName: string | undefined,
      rest: string | undefined,
      at: number,
    ) => {
      if (token === "<") return "&lt;";
      if (rawName === undefined)
        return token.replace(WRITTEN_ADDRESS, (address) => {
          const plain = decoded(address);
          return maskAddress(plain) === plain ? address : mask(plain);
        });
      const name = rawName.toLowerCase();
      if (closing) {
        if (name !== "a") return `</${name}>`;
        const close = linked ? "</a>" : "";
        linked = false;
        return close;
      }
      const attributes = attributesOf(rest ?? "");
      const kept = [...attributes].filter(([key]) =>
        PUBLIC_ATTRIBUTES.has(key),
      );
      if (name === "img") {
        const src = publicImage(attributes);
        if (src === null) return "";
        kept.push(["src", src]);
      }
      if (name === "a") {
        const href = attributes.get("href");
        const address =
          href === undefined
            ? undefined
            : publicLink(href, textUntilLinkEnds(html, at + token.length));
        linked = address !== null;
        if (address === null) return "";
        if (address !== undefined) kept.push(["href", address]);
      }
      const written = kept
        .map(([key, value]) => ` ${key}="${encoded(value)}"`)
        .join("");
      return `<${name}${written}>`;
    },
  );
  return withoutAddresses(clean, emails);
}

const cut = (text: string, limit: number) => {
  if (text.length <= limit) return text;
  const start = text.slice(0, limit).toWellFormed();
  const space = start.lastIndexOf(" ");
  return `${start.slice(0, space > limit / 2 ? space : limit).trimEnd()}…`;
};

export const openingOf = (text: string) => {
  const whole = text.trim();
  const limit = Math.min(400, Math.ceil(whole.length / 4));
  const paragraph = whole.lastIndexOf("\n\n", limit);
  return paragraph > limit / 2
    ? whole.slice(0, paragraph).trimEnd()
    : cut(whole, limit);
};
export const shortQuote = (text: string) => cut(text, 300);
