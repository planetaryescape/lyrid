import Link from "next/link";
import { Fragment, memo, type ReactNode } from "react";

// The last alternative is a link whose address is unusable or cut off (a
// stream that ended mid-link); it falls through to showing the text alone.
const INLINE =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(¶\s?\d+(?:\s*[–-]\s*\d+)?)|\[([^\]\n]+)\]\((https?:\/\/[^)\s]+|\/read\/[a-z0-9]+)\)|(?<![*\w])\*([^*\n]+)\*(?![*\w])|\[([^\]\n]+)\]\((?:[^)\n]*\)|[^)\n]*$)/g;

function renderInline(
  text: string,
  onJump: ((index: number) => void) | undefined,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(text.slice(last, index));
    const [token, code, bold, ref, linkText, linkUrl, italic, brokenLinkText] =
      match;
    if (code) {
      nodes.push(
        <code
          key={index}
          className="font-mono text-[0.86em] px-1 py-px rounded bg-[var(--reader-chip)] text-[var(--reader-fg)]"
        >
          {code.slice(1, -1)}
        </code>,
      );
    } else if (bold) {
      nodes.push(
        <strong key={index} className="font-semibold text-[var(--reader-fg)]">
          {bold.slice(2, -2)}
        </strong>,
      );
    } else if (italic) {
      nodes.push(<em key={index}>{italic}</em>);
    } else if (ref && onJump) {
      const first = Number(ref.match(/\d+/)?.[0]);
      nodes.push(
        <button
          key={index}
          type="button"
          onClick={() => onJump(first - 1)}
          title={`Jump to ${ref.replace(/\s/g, "")}`}
          className="inline-flex items-center align-[0.08em] mx-px px-1.5 h-[1.35em] rounded-md font-mono text-[0.72em] tabular-nums bg-[var(--reader-chip)] text-[var(--reader-muted)] hover:text-[var(--ink)] transition-colors"
        >
          {ref.replace(/\s/g, "")}
        </button>,
      );
    } else if (linkUrl?.startsWith("/read/")) {
      // Links to articles in the reader's own library
      nodes.push(
        <Link
          key={index}
          href={linkUrl}
          className="font-medium text-[var(--reader-fg)] underline decoration-[var(--pencil-rule)] decoration-[1.5px] underline-offset-[3px] hover:decoration-[var(--ink)]"
        >
          {linkText}
        </Link>,
      );
    } else if (linkUrl) {
      nodes.push(
        <a
          key={index}
          href={linkUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={linkUrl}
          className="text-[var(--ink)] underline decoration-[var(--pencil-rule)] underline-offset-2 hover:decoration-[var(--ink)]"
        >
          {linkText}
        </a>,
      );
    } else if (brokenLinkText) {
      nodes.push(brokenLinkText);
    } else {
      nodes.push(token);
    }
    last = index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export const CompanionAnswer = memo(function CompanionAnswer({
  text,
  lead,
  streaming,
  onJump,
  readable = false,
}: {
  text: string;
  lead: boolean;
  streaming: boolean;
  onJump?: (index: number) => void;
  /** Uses reader typography when the answer has its own pane. */
  readable?: boolean;
}) {
  const paragraphs = text.trim().split(/\n{2,}/);
  // A paragraph whose later lines start with "- " or "* " is a lead line and a list
  const listOf = (paragraph: string) => {
    const lines = paragraph.split("\n");
    const items = lines.filter((l) => /^\s*[-*]\s+/.test(l));
    if (items.length < 2) return null;
    const head = lines.filter((l) => !/^\s*[-*]\s+/.test(l)).join(" ");
    return { head, items: items.map((l) => l.replace(/^\s*[-*]\s+/, "")) };
  };
  return (
    <div className="space-y-3">
      {paragraphs.map((paragraph, i) => {
        const isLast = i === paragraphs.length - 1;
        const list = i === 0 && lead ? null : listOf(paragraph);
        if (list)
          return (
            <div
              key={i}
              className={
                readable
                  ? "text-[length:var(--reader-size,18px)] leading-[var(--reader-leading,1.7)] text-[var(--reader-fg)]"
                  : "text-[14px] leading-[1.7] text-[var(--reader-fg-soft)]"
              }
            >
              {list.head && <p>{renderInline(list.head, onJump)}</p>}
              <ul className="mt-1 list-disc space-y-1 pl-5 marker:text-[var(--reader-muted)]">
                {list.items.map((item, j) => (
                  <li key={j}>{renderInline(item, onJump)}</li>
                ))}
              </ul>
              {streaming && isLast && (
                <span className="companion-caret" aria-hidden />
              )}
            </div>
          );
        const content = (
          <Fragment key="content">
            {renderInline(paragraph.replace(/\n/g, " "), onJump)}
            {streaming && isLast && (
              <span className="companion-caret" aria-hidden />
            )}
          </Fragment>
        );
        return i === 0 && lead ? (
          <p
            key={i}
            className={
              readable
                ? "text-[length:var(--reader-size,18px)] leading-[var(--reader-leading,1.7)] font-medium text-[var(--reader-fg)]"
                : "text-[15px] leading-[1.6] font-medium text-[var(--reader-fg)]"
            }
          >
            {content}
          </p>
        ) : (
          <p
            key={i}
            className={
              readable
                ? "text-[length:var(--reader-size,18px)] leading-[var(--reader-leading,1.7)] text-[var(--reader-fg)]"
                : "text-[14px] leading-[1.7] text-[var(--reader-fg-soft)]"
            }
          >
            {content}
          </p>
        );
      })}
    </div>
  );
});
