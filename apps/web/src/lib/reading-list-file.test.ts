import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { readReadingList } from "./reading-list-file";

const read = (data: string, name = "list.csv") =>
  readReadingList(name, strToU8(data));

describe("reading list exports", () => {
  it("joins Pocket parts, keeps archived items apart and folds equivalent links", () => {
    const header = "title,url,time_added,cursor,tags,status\r\n";
    const zip = zipSync({
      "export/part_000000.csv": strToU8(
        `\uFEFF${header}"One, two\nthree",https://example.org/news/?id=8#ch,1622000000,78,one|two,unread`,
      ),
      "export/part_000001.csv": strToU8(
        `${header}Again,https://example.org/news?id=8,1622000000,,three,archive\nOther,https://example.org/news?id=9,1623000000,,,archive`,
      ),
      "export/highlights.csv": strToU8(
        "url,title\nhttps://unrelated.example,Other",
      ),
    });
    const result = readReadingList("pocket.zip", zip);
    expect(result).toMatchObject({
      source: "Pocket",
      duplicates: 1,
      skipped: 0,
    });
    expect(result.entries).toHaveLength(2);
    expect(result.entries[0]).toMatchObject({
      title: "One, two\nthree",
      url: "https://example.org/news/?id=8",
      savedAt: 1622000000000,
      tags: ["one", "two"],
    });
    expect(result.entries[0].archived).toBeFalsy();
    expect(result.entries[1].archived).toBe(true);
  });
  it("rejects unrelated HTML, mixed archives and parts in different directories", () => {
    const csv = strToU8(
      "title,url,time_added,status\nOne,https://a.example,1622000000,unread",
    );
    const html = strToU8(
      '<!DOCTYPE NETSCAPE-Bookmark-file-1><dl><dt><a href="https://b.example">Another bookmark</a></dl>',
    );
    expect(() =>
      read(
        '<html><article><p><a href="https://one.example">Reference</a></p></article><footer><a href="https://other.example/unsubscribe">Unsubscribe</a></footer></html>',
        "Article.html",
      ),
    ).toThrow(/No public article/u);
    expect(() =>
      readReadingList(
        "mixed.zip",
        zipSync({ "part_000000.csv": csv, "other/Bookmarks.html": html }),
      ),
    ).toThrow(/more than one reading list/u);
    expect(() =>
      readReadingList(
        "mixed.zip",
        zipSync({ "one/part_000000.csv": csv, "other/part_000001.csv": csv }),
      ),
    ).toThrow(/more than one reading list/u);
  });
  it("preserves the Reader library date and the tags in its exported list", () => {
    const csv = `Title,URL,ID,Document tags,Saved date,Reading progress,Location,Seen\nPaper,https://a.example,x,"['ml', 'rivers, lakes', 'Ada\\'s', '研究']",2025-02-01 12:34:56+00:00,0.7,later,True`;
    expect(read(csv)).toMatchObject({
      source: "Readwise Reader",
      entries: [
        {
          tags: ["ml", "rivers, lakes", "Ada's", "研究"],
          savedAt: Date.UTC(2025, 1, 1, 12, 34, 56),
        },
      ],
    });
  });
  it("keeps Instapaper folders named Read, Finished or Trash", () => {
    const csv =
      "URL,Title,Selection,Folder\nhttps://a.example,A,,Read\nhttps://b.example,B,,Finished\nhttps://c.example,C,,Trash\nhttps://d.example,D,,Archive";
    const list = read(csv);
    expect(list.entries.map((item) => item.folder)).toEqual([
      "Read",
      "Finished",
      "Trash",
      undefined,
    ]);
    expect(
      list.entries.filter((item) => item.archived).map((item) => item.title),
    ).toEqual(["D"]);
  });
  it("imports only Karakeep links and resolves list identifiers from the export", () => {
    const data = {
      lists: [{ id: "1", name: "Travels" }],
      bookmarks: [
        {
          content: { type: "link", url: "https://a.example" },
          createdAt: 1622000000,
          title: "A",
          tags: ["Maps"],
          lists: ["1"],
          note: "A ferry",
          archived: true,
        },
        {
          content: { type: "text", text: "https://private.example" },
          title: "Draft",
        },
        {
          content: { type: "asset", url: "https://temp.example" },
          title: "Attachment",
        },
      ],
    };
    const list = read(JSON.stringify(data), "karakeep-export-2026-12-02.json");
    expect(list).toMatchObject({
      source: "Karakeep",
      skipped: 2,
      entries: [
        {
          title: "A",
          tags: ["Maps"],
          folder: "Travels",
          archived: true,
          note: "A ferry",
          savedAt: 1622000000000,
        },
      ],
    });
  });
  it("preserves memberships across repeated URLs and Karakeep lists with punctuation", () => {
    const list = read(
      JSON.stringify({
        lists: [
          { id: "a", name: "A, B" },
          { id: "b", name: "C" },
        ],
        bookmarks: [
          {
            content: { type: "link", url: "https://example.org/shared" },
            lists: ["a", "b"],
          },
          {
            content: { type: "link", url: "https://example.org/only" },
            lists: ["a"],
          },
        ],
      }),
      "bookmarks.json",
    );
    expect(list.entries).toHaveLength(2);
    expect(list.folders?.get("A, B")).toHaveLength(2);
    expect(list.folders?.get("C")).toMatchObject([
      { folder: "C", url: "https://example.org/shared" },
    ]);
    const csv = read(
      "URL,Folder,Selection\nhttps://a.example,x,First\nhttps://a.example,y,Other",
    );
    expect(csv.entries).toHaveLength(1);
    expect(csv.folders?.get("y")).toMatchObject([
      { folder: "y", note: "Other" },
    ]);
  });

  it("treats Raindrop folder titles as names in CSV and bookmarks", () => {
    const csv =
      "url,folder,title,note,tags,created\nhttps://a.example,Archive,A,,,2025-03-02\nhttps://b.example,Trash,B,,,2025-03-03";
    const list = readReadingList(
      "rain.zip",
      zipSync({ "Raindrop.io-Export.csv": strToU8(csv) }),
    );
    expect(list.entries.map((item) => item.folder)).toEqual([
      "Archive",
      "Trash",
    ]);
    expect(list.entries.some((item) => item.archived)).toBe(false);
    const html =
      '<!DOCTYPE NETSCAPE-Bookmark-file-1><dl><dt><h3>Archive</h3><dl><dt><a href="https://a.example/">A</a></dl><dt><h3>Reading List</h3><dl><dt><a href="https://b.example/">B</a></dl></dl>';
    const exportFile = readReadingList(
      "rain.zip",
      zipSync({ "Raindrop.io-Export.html": strToU8(html) }),
    );
    expect(exportFile.source).toBe("Raindrop.io");
    expect(exportFile.entries.map((item) => item.folder)).toEqual([
      "Archive",
      "Reading List",
    ]);
    expect(exportFile.entries.some((item) => item.archived)).toBe(false);
  });
  it("keeps the active entry when the archive has a copy, in either order", () => {
    const active = "https://article.example,Today,Current note,Home,,";
    const archived = "https://article.example,Yesterday,Private note,Archive,,";
    for (const order of [
      [active, archived],
      [archived, active],
    ]) {
      const result = read(
        `URL,Title,Selection,Folder,Timestamp,Tags\n${order.join("\n")}`,
      );
      expect(result.duplicates).toBe(1);
      expect(result.entries).toMatchObject([
        { title: "Today", note: "Current note" },
      ]);
      expect(result.entries[0].archived).toBeFalsy();
    }
  });
  it("recognises old Pocket lists and decodes html", () => {
    const result = read(
      '<h1>Unread</h1><ul><li><a href="https://a.example" time_added="1432341234" tags="a,b">A &amp; B</a></li></ul><h1>Read Archive</h1><ul><li><a href="https://b.example">B</a></li></ul>',
      "ril_export.html",
    );
    expect(result.source).toBe("Pocket");
    expect(result.entries.find((e) => e.title === "A & B")?.tags).toEqual([
      "a",
      "b",
    ]);
    expect(result.entries.find((e) => e.title === "B")?.archived).toBe(true);
  });
  it("takes only Safari’s Reading List when an export contains multiple folders", () => {
    const zip = zipSync({
      "Passwords.csv": strToU8(
        "Title,URL,Username,Password\nPrivate,https://unrelated.example,private,fake",
      ),
      "Bookmarks.html": strToU8(
        '<!DOCTYPE NETSCAPE-Bookmark-file-1><dl><dt><h3>Favourites</h3><dl><dt><a href="https://a.example/">A</a></dl><dt><h3>com.apple.ReadingList</h3><dl><dt><a href="https://b.example/">B</a><dd>Details</dl></dl>',
      ),
    });
    const result = readReadingList("Safari.zip", zip);
    expect(result.source).toBe("Safari Reading List");
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({ title: "B", note: "Details" });
  });
  it("reads Instapaper CSV with JSON tags, quotes and no timestamp", () => {
    const result = read(
      'URL,Title,Selection,Folder,Timestamp,Tags\nhttps://study.example,Study,"Use ""this""",Archive,,"[""reading"",""rivers""]"',
    );
    expect(result.source).toBe("Instapaper");
    expect(result.entries[0]).toMatchObject({
      archived: true,
      tags: ["reading", "rivers"],
      note: 'Use "this"',
    });
  });
  it("preserves Raindrop folders and text notes", () => {
    expect(
      read(
        'url,folder,title,note,tags,created\nhttps://rain.example,Ideas,Rain,Compare,"rain,water",2025-01-01T00:00:00Z',
      ),
    ).toMatchObject({
      source: "Raindrop.io",
      entries: [
        {
          folder: "Ideas",
          note: "Compare",
          tags: ["rain", "water"],
          savedAt: Date.UTC(2025, 0, 1),
        },
      ],
    });
  });
  it("recognises Matter, Reader, GoodLinks, Omnivore and plain links", () => {
    expect(
      read(
        "Article URL,Title\nhttps://one.example,Article",
        "Matter History.csv",
      ).source,
    ).toBe("Matter");
    expect(
      read(
        "Source URL,Title,Location,Reading Progress\nhttps://one.example,Article,archive,0.5",
      ).entries[0].archived,
    ).toBe(true);
    expect(
      read(
        '[{"url":"https://one.example","readAt":null,"starred":true}]',
        "links.json",
      ).source,
    ).toBe("GoodLinks");
    const zip = zipSync({
      "metadata_1_to_10.json": strToU8(
        '[{"url":"https://one.example","labels":["Maps"],"savedAt":"2024-01-02","state":"ARCHIVED"}]',
      ),
    });
    expect(readReadingList("export.zip", zip)).toMatchObject({
      source: "Omnivore",
      entries: [{ archived: true, tags: ["Maps"] }],
    });
    expect(
      read("https://example.org\nhttp://example.com/page", "links.txt").entries,
    ).toHaveLength(2);
  });
  it("keeps usable JSON links when other records or optional fields are malformed", () => {
    const input = {
      items: [
        null,
        { url: { href: "https://unusable.example" } },
        "https://a.example",
        {
          url: "https://b.example",
          tags: [null, { name: "News" }, { title: "Maps" }],
          title: { text: "Do not copy" },
          createdAt: { toString: 42 },
          note: ["not a note"],
        },
      ],
    };
    const result = read(JSON.stringify(input), "library.json");
    expect(result.skipped).toBe(2);
    expect(result.entries.map((row) => row.url)).toEqual([
      "https://a.example/",
      "https://b.example/",
    ]);
    expect(result.entries[1].tags).toEqual(["News", "Maps"]);
    expect(result.entries[1].savedAt).toBeUndefined();
    expect(result.entries[1].note).toBeUndefined();
  });

  it("rejects unrelated exports and skips temporary private links", () => {
    expect(() =>
      read(
        "Title,URL,Username,Password\nPrivate,https://a.example,name,placeholder",
      ),
    ).toThrow(/login or payment/u);
    expect(() =>
      read(
        '[{"url":"https://one.example"},{"url":"https://a.example","card_number":""}]',
        "list.json",
      ),
    ).toThrow(/login or payment/u);
    expect(() =>
      read("Name,Url\nPrivate,https://a.example", "Passwords.csv"),
    ).toThrow(/login or payment/u);
    const result = read(
      "URL\nhttps://one.example/?X-Amz-Signature=private\nhttps://two.example/?id=1\nhttps://three.example/?access_token=private",
    );
    expect(result.entries.map((entry) => entry.url)).toEqual([
      "https://two.example/?id=1",
    ]);
    expect(result.skipped).toBe(2);
  });
  it("skips private, non-web and invalid entries and rejects unrelated files", () => {
    expect(
      read(
        "url,title\njavascript:alert(1),Skip\nfile:///here,Skip\nhttps://private:fake@site.example,Skip\nhttp://localhost,Skip\nhttps://a.example,Yes",
      ).skipped,
    ).toBe(4);
    expect(() => read("noise")).toThrow(/No public article/);
    expect(() => read('url,title\nhttps://one.example,"Open')).toThrow(/CSV/u);
    expect(() =>
      readReadingList(
        "other.zip",
        zipSync({
          "Passwords.csv": strToU8("url,title\nhttps://a.example,Private"),
        }),
      ),
    ).toThrow(/No reading list/u);
  });
});
