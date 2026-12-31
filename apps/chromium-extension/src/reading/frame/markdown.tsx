import { Fragment, memo } from "react";

export type InlineToken =
  | { type: "text"; value: string }
  | { type: "code"; value: string }
  | { type: "bold"; value: string }
  | { type: "italic"; value: string }
  | { type: "paragraphRef"; label: string; paragraphIndex: number }
  | { type: "link"; label: string; href: string };

export type MarkdownBlock =
  | { type: "paragraph"; tokens: InlineToken[] }
  | { type: "list"; lead: InlineToken[] | null; items: InlineToken[][] };

const INLINE =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(¶\s?\d+(?:\s*[–-]\s*\d+)?)|\[([^\]\n]+)\]\((https:\/\/[^)\s]+)\)|(?<![*\w])\*([^*\n]+)\*(?![*\w])|\[([^\]\n]+)\]\((?:[^)\n]*\)|[^)\n]*$)/g;

export function parseInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const index = match.index ?? 0;
    if (index > last) {
      tokens.push({ type: "text", value: text.slice(last, index) });
    }
    const [
      full,
      code,
      bold,
      ref,
      linkLabel,
      linkHref,
      italic,
      brokenLinkLabel,
    ] = match;
    if (code) {
      tokens.push({ type: "code", value: code.slice(1, -1) });
    } else if (bold) {
      tokens.push({ type: "bold", value: bold.slice(2, -2) });
    } else if (italic) {
      tokens.push({ type: "italic", value: italic });
    } else if (ref) {
      const first = Number(ref.match(/\d+/)?.[0] ?? "0");
      if (first >= 1) {
        tokens.push({
          type: "paragraphRef",
          label: ref.replace(/\s+/g, ""),
          paragraphIndex: first - 1,
        });
      } else {
        tokens.push({ type: "text", value: full });
      }
    } else if (linkLabel && linkHref) {
      let valid = false;
      try {
        const parsed = new URL(linkHref);
        valid = parsed.protocol === "https:";
      } catch {
        valid = false;
      }
      if (valid) {
        tokens.push({ type: "link", label: linkLabel, href: linkHref });
      } else {
        tokens.push({ type: "text", value: linkLabel });
      }
    } else if (brokenLinkLabel) {
      tokens.push({ type: "text", value: brokenLinkLabel });
    } else {
      tokens.push({ type: "text", value: full });
    }
    last = index + full.length;
  }
  if (last < text.length) {
    tokens.push({ type: "text", value: text.slice(last) });
  }
  return tokens;
}

export function parseMarkdown(text: string): MarkdownBlock[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const rawBlocks = trimmed.split(/\n{2,}/);
  return rawBlocks.map((block) => {
    const lines = block.split("\n");
    const listLines = lines.filter((line) => /^\s*[-*]\s+/.test(line));
    if (listLines.length >= 2) {
      const headLines = lines.filter((line) => !/^\s*[-*]\s+/.test(line));
      const head = headLines.join(" ").trim();
      return {
        type: "list",
        lead: head ? parseInline(head) : null,
        items: listLines.map((line) =>
          parseInline(line.replace(/^\s*[-*]\s+/, "")),
        ),
      };
    }
    return {
      type: "paragraph",
      tokens: parseInline(block.replace(/\n/g, " ")),
    };
  });
}

function renderTokens(
  tokens: InlineToken[],
  onJump: ((paragraphIndex: number) => void) | undefined,
) {
  return tokens.map((token, idx) => {
    switch (token.type) {
      case "text":
        return <Fragment key={idx}>{token.value}</Fragment>;
      case "code":
        return (
          <code key={idx} className="md-code">
            {token.value}
          </code>
        );
      case "bold":
        return (
          <strong key={idx} className="md-bold">
            {token.value}
          </strong>
        );
      case "italic":
        return <em key={idx}>{token.value}</em>;
      case "paragraphRef":
        if (!onJump) {
          return (
            <span key={idx} className="para-chip">
              {token.label}
            </span>
          );
        }
        return (
          <button
            key={idx}
            type="button"
            className="para-chip"
            onClick={() => onJump(token.paragraphIndex)}
            title={`Jump to ${token.label}`}
          >
            {token.label}
          </button>
        );
      case "link":
        return (
          <a
            key={idx}
            href={token.href}
            target="_blank"
            rel="noopener noreferrer"
            title={token.href}
            className="md-link"
          >
            {token.label}
          </a>
        );
      default:
        return null;
    }
  });
}

export const MarkdownText = memo(function MarkdownText({
  text,
  lead = false,
  streaming = false,
  onJump,
}: {
  text: string;
  lead?: boolean;
  streaming?: boolean;
  onJump?: (paragraphIndex: number) => void;
}) {
  const blocks = parseMarkdown(text);
  return (
    <div className="md-prose">
      {blocks.map((block, i) => {
        const isLast = i === blocks.length - 1;
        if (block.type === "list") {
          return (
            <div key={i} className="md-list-wrap">
              {block.lead && <p>{renderTokens(block.lead, onJump)}</p>}
              <ul className="md-list">
                {block.items.map((item, j) => (
                  <li key={j}>{renderTokens(item, onJump)}</li>
                ))}
              </ul>
              {streaming && isLast && (
                <span className="stream-caret" aria-hidden="true" />
              )}
            </div>
          );
        }
        return (
          <p key={i} className={i === 0 && lead ? "md-lead" : undefined}>
            {renderTokens(block.tokens, onJump)}
            {streaming && isLast && (
              <span className="stream-caret" aria-hidden="true" />
            )}
          </p>
        );
      })}
    </div>
  );
});
