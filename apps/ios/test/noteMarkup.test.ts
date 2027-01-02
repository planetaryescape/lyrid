import { describe, expect, it } from "vitest";
import {
  htmlPlain,
  mergedNote,
  noteHtml,
  notePlain,
  noteText,
} from "../src/features/notes/noteMarkup";

const delicate = [
  '<p><a href="/read/abc">here</a> end</p>',
  '<p><a href="page.html">here</a> end</p>',
  '<p><a href="https://a.com/b_(c)">here</a> end</p>',
  '<p><a href="#part">[1]</a> and <a href="https://a.com">a ] b</a> end</p>',
  '<p><a target="_blank" rel="noopener" href="https://a.com/?a=1&amp;b=2">x</a> end</p>',
  "<p>2*3*4 end</p>",
  "<p>**loud** and ~~gone~~ end</p>",
  "<p>snake_case_name and _this_ and __that__ end</p>",
  "<p>the `flag` end</p>",
  "<p>say &lt;u&gt;x&lt;/u&gt; end</p>",
  "<p>a \\*b\\* and C:\\dir\\ end</p>",
  "<p>[x](https://a.com) end</p>",
  "<p><strong>a</strong><em>b</em> end</p>",
  "<p><em>a</em><strong>b</strong> end</p>",
  "<p><em><strong>a</strong> b</em> end</p>",
  "<p><em>a <strong>b</strong></em> end</p>",
  "<p><em>a<strong>b</strong></em> end</p>",
  "<p><strong>a<em>b</em></strong> end</p>",
  "<p><strong><em>a</em> b</strong> end</p>",
  "<p>un<em>believ</em>able end</p>",
  "<p><strong>2*3</strong>*4 end</p>",
  "<p><code>a`b</code> end</p>",
  "<p>- no list end</p>",
  "<p>1. no list end</p>",
  "<p># no heading end</p>",
  "<p>&gt; no quote end</p>",
  "<p>• no list end</p>",
  "<p>one<br>- two<br>3) end</p>",
  "<ul><li><p>2*3*4</p></li><li><p>- inner end</p></li></ul>",
  "<blockquote><p># said end</p></blockquote>",
  "<h3>2*3*4 end</h3>",
  "<pre><code>```\na\n```\nend</code></pre>",
];

const blocks = [
  '<p>See <a href="https://a.com/b_(c)">the *source*</a> and <u>this</u></p>',
  "<p>Second<br>line with <strong>bold <em>and soft</em></strong></p>",
  "<ul><li><p>one</p><ul><li><p>inner</p></li></ul></li><li><p>two</p></li></ul>",
  '<ol start="3"><li><p>three</p></li><li><p>four</p><p>more</p></li></ol>',
  "<blockquote><p>said</p><p>again</p></blockquote>",
  '<pre><code class="language-swift">let a = 1 &lt; 2\n\n- b *c*</code></pre>',
  "<hr>",
  "<p>Use <code>a*b*c</code></p>",
];

describe("note markup", () => {
  it("keeps formatting through the account", () => {
    const written = "# Why\nIt is **bold** & <odd>\n- one\n- two\n> said";
    const html = noteHtml(written);
    expect(html).toBe(
      "<h3>Why</h3><p>It is <strong>bold</strong> &amp; &lt;odd&gt;</p><ul><li><p>one</p></li><li><p>two</p></li></ul><blockquote><p>said</p></blockquote>",
    );
    expect(noteText(html).split("\n").filter(Boolean)).toEqual([
      "### Why",
      "It is **bold** & <odd>",
      "- one",
      "- two",
      "> said",
    ]);
    expect(noteHtml(noteText(html))).toBe(html);
    expect(notePlain("**Bold** and *soft*")).toBe("Bold and soft");
  });

  it("round trips blocks", () => {
    for (const block of blocks.slice(1)) {
      expect(noteHtml(noteText(block))).toBe(block);
    }
    const whole = blocks.join("");
    expect(noteHtml(noteText(whole), whole)).toBe(whole);
    expect(noteHtml(noteText(whole).replace("two", "**two**"), whole)).toBe(
      whole.replace("two", "<strong>two</strong>"),
    );
    expect(noteHtml("One\n\nTwo")).toBe("<p>One</p><p>Two</p>");
    expect(noteHtml("[x](javascript:alert)")).toBe(
      "<p>[x](javascript:alert)</p>",
    );
    expect(notePlain("[x](https://a.com) <u>y</u>\n- z")).toBe("x y\n\n- z");
    expect(noteHtml("New", "<p></p>")).toBe("<p>New</p>");
    expect(htmlPlain("<p>a &amp; b</p>")).toBe("a & b");
  });

  it("keeps a block's own formatting when it is edited", () => {
    for (const html of delicate) {
      const text = noteText(html);
      expect(noteHtml(text, html)).toBe(html);
      expect(noteHtml(text.replace("end", "END"), html), text).toBe(
        html.replace("end", "END"),
      );
    }
  });

  it("merges edits from two places", () => {
    expect(
      mergedNote(
        "<p>a</p><p>mine</p>",
        "<p>a</p><p>b</p>",
        "<p>theirs</p><p>b</p>",
      ),
    ).toBe("<p>theirs</p><p>mine</p>");
  });
});

it("keeps a picture that is all a note holds", () => {
  const picture = '<p><img src="https://example.test/a.png"></p>';
  expect(noteHtml("New words", picture)).toBe(`${picture}<p>New words</p>`);
});
