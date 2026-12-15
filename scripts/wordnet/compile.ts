import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { Schema } from "effect";
import { gzipSync, strFromU8, strToU8, unzipSync } from "fflate";
import { buildClues } from "./associations";

const source = "https://en-word.net/downloads/english-wordnet-2026-json.zip";
const digest =
  "126d271824ccfb57a991bbdfdf4d73b2662bda54b461a010b1aed83eb2a04597";
const input = process.argv[2];
if (!input) throw new Error(`Download ${source} and pass the ZIP file path.`);
const bytes = await Bun.file(input).bytes();
if (createHash("sha256").update(bytes).digest("hex") !== digest)
  throw new Error("The dictionary doesn’t match the 2026 edition.");
const files = Object.entries(unzipSync(bytes)).sort(([a], [b]) =>
  a < b ? -1 : a > b ? 1 : 0,
);
const directory = resolve(import.meta.dir, "../../apps/web/public/dictionary");
const notice = await Bun.file(
  resolve(directory, "OpenEnglishWordnet.txt"),
).text();
const db = new Database(":memory:");
db.exec(`
  CREATE TABLE senses (id INTEGER PRIMARY KEY, part TEXT NOT NULL, definition TEXT NOT NULL);
  CREATE TABLE words (
    word TEXT NOT NULL, sense INTEGER NOT NULL, rank INTEGER NOT NULL, proper INTEGER NOT NULL, sound TEXT, base TEXT,
    PRIMARY KEY (word, sense)
  ) WITHOUT ROWID;
`);
const addSense = db.prepare("INSERT INTO senses VALUES (?, ?, ?)");
const addWord = db.prepare(
  `INSERT INTO words VALUES (?, ?, ?, ?, ?, ?)
   ON CONFLICT(word, sense) DO UPDATE SET
     rank=excluded.rank, proper=excluded.proper, sound=excluded.sound, base=excluded.base
   WHERE words.proper > excluded.proper`,
);
const examples = Schema.Array(
  Schema.Union([Schema.String, Schema.Struct({ text: Schema.String })]),
);
const parseSenses = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        definition: Schema.Array(Schema.String),
        members: Schema.Array(Schema.String),
        example: Schema.optional(examples),
        partOfSpeech: Schema.String,
      }),
    ),
  ),
);
const parseEntries = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Record(
      Schema.String,
      Schema.Record(
        Schema.String,
        Schema.Struct({
          pronunciation: Schema.optional(
            Schema.Array(Schema.Struct({ value: Schema.String })),
          ),
          sense: Schema.Array(Schema.Struct({ synset: Schema.String })),
          form: Schema.optional(Schema.Array(Schema.String)),
        }),
      ),
    ),
  ),
);
const plainText = Schema.is(Schema.String);
const corpus: string[] = [];
const key = (term: string) =>
  term.normalize().toLowerCase().replaceAll("’", "'").trim();
const ids = new Map<string, number>();
const heads = new Map<string, string>();
const usages = new Map<number, string>();
const forms = new Map<string, string | null>();

db.transaction(() => {
  for (const [file, body] of files) {
    if (!/\/(?:adj|noun|adv|verb)\.[^/]+\.json$/u.test(file)) continue;
    const senses = parseSenses(strFromU8(body));
    for (const [name, sense] of Object.entries(senses)) {
      const id = ids.size + 1;
      ids.set(name, id);
      if (sense.members[0]) heads.set(name, key(sense.members[0]));
      const examples = (sense.example ?? []).map((line) =>
        plainText(line) ? line : line.text,
      );
      if (examples.length > 0) usages.set(id, examples.join(" "));
      corpus.push(...sense.definition, ...examples);
      addSense.run(id, sense.partOfSpeech, sense.definition.join(" "));
    }
  }
  for (const [file, body] of files) {
    if (!file.includes("/entries-")) continue;
    const entries = parseEntries(strFromU8(body));
    for (const [name, groups] of Object.entries(entries)) {
      const term = key(name);
      const proper = Number(name !== name.toLowerCase());
      for (const group of Object.values(groups)) {
        const sound = group.pronunciation?.[0]?.value ?? null;
        const inflections = (group.form ?? [])
          .map(key)
          .filter((form) => form !== term);
        for (const form of inflections) {
          const previous = forms.get(form);
          forms.set(
            form,
            previous === undefined || previous === term ? term : null,
          );
        }
        const compound = (id: string) =>
          Number(heads.get(id)?.endsWith(` ${term}`));
        const senses = group.sense.toSorted(
          (a, b) => compound(a.synset) - compound(b.synset),
        );
        for (const [rank, { synset }] of senses.entries()) {
          const id = ids.get(synset);
          if (!id) throw new Error(`Missing sense: ${synset}`);
          addWord.run(term, id, rank, proper, sound, null);
          for (const form of inflections)
            addWord.run(form, id, rank, proper, null, term);
        }
      }
    }
  }
})();
if (ids.size < 100_000) throw new Error("Incomplete English dictionary");
const rows = db.query<
  {
    word: string;
    id: number;
    part: string;
    sound: string | null;
    base: string | null;
    definition: string;
    meanings: number;
  },
  []
>(`
  SELECT word, id, part, sound, base, definition, COUNT(*) OVER (PARTITION BY word) AS meanings
  FROM words JOIN senses ON words.sense = senses.id
  ORDER BY word, proper, rank, (part = 'n') DESC, id
`);
const clues = buildClues(corpus, forms);
const lines = [JSON.stringify(notice)];
for (const {
  word,
  id,
  part,
  sound,
  base,
  definition,
  meanings,
} of rows.iterate()) {
  const hints = meanings > 1 ? clues(definition, usages.get(id) ?? "") : "";
  const fields = [word, id, part, sound, base, definition, hints];
  if (fields.some((value) => /[\0\t\r\n]/u.test(String(value))))
    throw new Error(`Invalid dictionary entry ${id}`);
  lines.push(fields.join("\t"));
}
console.log(
  db
    .query(
      "SELECT count(DISTINCT word) AS terms, count(DISTINCT sense) AS senses FROM words",
    )
    .get(),
);
db.close();
const output = gzipSync(strToU8(`${lines.join("\n")}\n`), {
  level: 9,
  mtime: 0,
});
await Bun.write(resolve(directory, "english-2026.tsv.gz"), output);
console.log(`Dictionary archive: ${output.length} bytes`);
