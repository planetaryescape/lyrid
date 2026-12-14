import { describe, expect, it } from "vitest";
import { marginNoteCopy } from "./margin-copy";

const note = {
  anchorText: "However, this logic is founded on an assumption.",
  content: "Serious critics do not claim this.\n\nThe framing is too broad.",
};

describe("a copied margin note", () => {
  it("carries the passage as a quotation, the commentary, and a link to the article", () => {
    const copy = marginNoteCopy(note, {
      title: "The Role of God's Moral Law",
      url: "https://example.com/moral-law",
    });
    expect(copy.text).toBe(
      [
        "> However, this logic is founded on an assumption.",
        "Serious critics do not claim this.",
        "The framing is too broad.",
        "— [The Role of God's Moral Law](https://example.com/moral-law)",
      ].join("\n\n"),
    );
    expect(copy.html).toBe(
      "<blockquote><p>However, this logic is founded on an assumption.</p></blockquote>" +
        "<p>Serious critics do not claim this.</p><p>The framing is too broad.</p>" +
        '<p>— <a href="https://example.com/moral-law">The Role of God\'s Moral Law</a></p>',
    );
  });

  it("keeps a link whole when the address has a bracket in it", () => {
    const copy = marginNoteCopy(note, {
      title: "Wiki",
      url: "https://example.com/a)b_(c)",
    });
    expect(copy.text).toContain("— [Wiki](https://example.com/a%29b_%28c%29)");
    expect(copy.html).toContain(
      '<a href="https://example.com/a)b_(c)">Wiki</a>',
    );
  });

  it("quotes every line of a passage that runs over paragraphs", () => {
    const copy = marginNoteCopy({
      anchorText: "First line\nsecond line\n\nNext paragraph",
      content: "A note.",
    });
    expect(copy.text).toBe(
      "> First line\n> second line\n>\n> Next paragraph\n\nA note.",
    );
    expect(copy.html).toBe(
      "<blockquote><p>First line<br>second line</p><p>Next paragraph</p></blockquote><p>A note.</p>",
    );
  });

  it("names an uploaded book without a link, and never writes markup from the text", () => {
    const copy = marginNoteCopy(
      { anchorText: "a < b", content: "<script>x</script> & more" },
      { title: "Systems [Thinking]", url: "upload:book" },
    );
    expect(copy.text).toContain("— Systems [Thinking]");
    expect(copy.html).toBe(
      "<blockquote><p>a &lt; b</p></blockquote><p>&lt;script&gt;x&lt;/script&gt; &amp; more</p><p>— Systems [Thinking]</p>",
    );
    expect(
      marginNoteCopy(note, { title: "A [draft]", url: "https://example.com" })
        .text,
    ).toContain("— [A \\[draft\\]](https://example.com)");
  });
});
