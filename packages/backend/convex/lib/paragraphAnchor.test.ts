import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import { anchorQuoteInHtml, extractParagraphs } from "./paragraphAnchor";

const BLOCK_SELECTOR =
  "p, li, h1, h2, h3, h4, h5, h6, blockquote, pre, figcaption";

function domParagraphs(html: string): string[] {
  const window = new Window();
  window.document.body.innerHTML = html;
  return Array.from(window.document.body.querySelectorAll(BLOCK_SELECTOR))
    .filter((el) => !el.querySelector(BLOCK_SELECTOR) && el.textContent?.trim())
    .map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim());
}

describe("extractParagraphs", () => {
  it("matches the reader DOM leaf-block numbering across complex HTML", () => {
    const fixtures = [
      `<article><h1>Title</h1><p>First <em>paragraph</em> with <a href="https://example.com">a link</a>.</p><p>Second paragraph.</p></article>`,
      `<div><blockquote><p>Quoted one.</p><p>Quoted two.</p></blockquote><p>After quote.</p></div>`,
      `<ul><li>Simple item</li><li><p>Wrapped item one</p><p>Wrapped item two</p></li></ul>`,
      `<figure><img src="x.png" alt="ignored"/><figcaption>Caption &amp; note &#8212; 2026</figcaption></figure><pre><code>const x = 1;</code></pre>`,
      `<p>Empty next</p><p>   </p><p>Third &ldquo;smart&rdquo; &lsquo;quote&rsquo; &hellip;</p>`,
      `<p>Implicit close one<p>Implicit close two<h2>Heading closes p</h2>`,
      `<p>Line one<br>line two</p><script>alert("no")</script><style>p{color:red}</style><p>Final</p>`,
    ];
    for (const html of fixtures) {
      expect(extractParagraphs(html)).toEqual(domParagraphs(html));
    }
  });
});

describe("anchorQuoteInHtml", () => {
  const article = `
    <article>
      <h1>Quiet Tools</h1>
      <p>The craft of reading is slow. The craft of reading stays with you.</p>
      <blockquote><p>Good tools fade into the work.</p></blockquote>
      <p>The craft of reading returns when you open the margin again.</p>
    </article>
  `;

  it("anchors a unique quote with paragraphIndex and occurrence 0", () => {
    expect(
      anchorQuoteInHtml(article, "Good tools fade into the work."),
    ).toEqual({
      text: "Good tools fade into the work.",
      paragraphIndex: 2,
      occurrence: 0,
    });
  });

  it("disambiguates repeated quotes within the same paragraph and across paragraphs using context", () => {
    expect(
      anchorQuoteInHtml(article, "The craft of reading", {
        prefix: "is slow.",
        suffix: "stays with you.",
      }),
    ).toEqual({
      text: "The craft of reading",
      paragraphIndex: 1,
      occurrence: 1,
    });

    expect(
      anchorQuoteInHtml(article, "The craft of reading", {
        suffix: "returns when you open",
      }),
    ).toEqual({
      text: "The craft of reading",
      paragraphIndex: 3,
      occurrence: 0,
    });
  });

  it("anchors a multi-paragraph quote to its starting paragraph without occurrence", () => {
    expect(
      anchorQuoteInHtml(
        article,
        "Good tools fade into the work. The craft of reading returns",
      ),
    ).toEqual({
      text: "Good tools fade into the work. The craft of reading returns",
      paragraphIndex: 2,
    });
  });

  it("leaves tied matches unplaced for captures, including ties across paragraphs", () => {
    const options = { requireUnique: true };
    expect(
      anchorQuoteInHtml("<p>slow then slow</p>", "slow", options),
    ).toBeNull();
    expect(
      anchorQuoteInHtml(
        "<p>read slowly</p><p>read</p><p>slowly</p>",
        "read slowly",
        options,
      ),
    ).toBeNull();
    expect(
      anchorQuoteInHtml("<p>read slowly</p><p>read slowly</p>", "slowly", {
        ...options,
        prefix: "read",
      }),
    ).toBeNull();
    expect(
      anchorQuoteInHtml(
        "<p>read slowly</p><p>read</p><p>slowly now</p>",
        "read slowly",
        { ...options, suffix: "now" },
      ),
    ).toEqual({ text: "read slowly", paragraphIndex: 1 });
    expect(anchorQuoteInHtml("<p>slow then slow</p>", "slow")).toEqual({
      text: "slow",
      paragraphIndex: 0,
      occurrence: 0,
    });
  });

  it("returns null when the quote is absent from the stored article HTML", () => {
    expect(
      anchorQuoteInHtml(article, "Subscribe to our weekly newsletter"),
    ).toBeNull();
  });

  it("decodes full HTML5 named character references like &eacute;", () => {
    const html =
      "<p>Caf&eacute; opens early with cr&egrave;me br&ucirc;l&eacute;e.</p>";
    expect(anchorQuoteInHtml(html, "Café opens early")).toEqual({
      text: "Café opens early",
      paragraphIndex: 0,
      occurrence: 0,
    });
  });

  it("prefers a higher-scoring spanning match over an unrelated single-paragraph match", () => {
    const html = "<p>alpha beta alone</p><p>pre alpha</p><p>beta suffix</p>";
    expect(
      anchorQuoteInHtml(html, "alpha beta", {
        prefix: "pre",
        suffix: "suffix",
      }),
    ).toEqual({
      text: "alpha beta",
      paragraphIndex: 1,
    });
  });
});
