const paragraph = (text: string) => `<p>${text}</p>`;

const places = [
  "the north quay",
  "the ferry steps",
  "the lower lock",
  "the boatyard slip",
  "the fish market wall",
  "the old coal pier",
];
const causes = [
  "a long swell from the west",
  "two days of rain upstream",
  "a still night with no wind",
  "a storm that never reached the town",
  "the spring tide",
];

const log = Array.from({ length: 30 }, (_, i) =>
  paragraph(
    `Day ${i + 1}. The gauge at ${places[i % places.length]} rose ${12 + ((i * 7) % 41)} centimetres above its mark after ${causes[i % causes.length]}. The keeper wrote the height in pencil, then asked three people who worked beside the water what they had seen before the needle moved, because a number on its own had misled the office twice already that year.`,
  ),
);

export const HARBOUR = {
  url: "https://quayside-review.example.com/essays/the-harbour-that-listened",
  title: "The harbour that learned to listen",
  html: `<html><head><title>The harbour that learned to listen</title><meta name="author" content="Sample Author One"></head><body><article><h1>The harbour that learned to listen</h1>${[
    "Every harbour keeps two records. One is the tide table, printed a year ahead and pinned beside the office door. The other is kept by the people who tie up the boats, and nobody prints it at all.",
    "In Saltmere the two records disagreed for eleven years. The table said the lower lock was safe to open at half tide. The lock keepers said it was not, and opened it late, and were fined for the delay.",
    "The argument ended when a new clerk did something plain. She put a gauge at the lock, read it every hour, and wrote beside each number what the keepers told her that hour.",
  ]
    .map(paragraph)
    .join("")}<h2>Measurement is a conversation</h2>${[
    "A gauge is precise, but it only answers the question it was built to answer. The keepers were vague, but they were answering the question that mattered: will a loaded barge touch the sill?",
    "The clerk’s notebook shows the two kinds of knowledge correcting each other. When the needle was right and the keepers were wrong, she could show them. When the keepers were right, she moved the gauge.",
    "Some engineers objected. If the instrument moves whenever someone complains, they said, it measures complaint and not water. It is a fair objection, and the notebook takes it seriously.",
  ]
    .map(paragraph)
    .join(
      "",
    )}<blockquote><p>A number you cannot question is only a rumour with a ruler.</p></blockquote><h2>The notebook, day by day</h2>${log.join("")}<h2>What the town kept</h2>${[
    "After a year the fines stopped. The table was not thrown away. It was reprinted with a column for the lock, and the column was filled in by the people who stood beside it.",
    "The lesson is small enough to carry home. Put the instrument where the work is, and leave room in the margin for whoever does the work.",
  ]
    .map(paragraph)
    .join("")}</article></body></html>`,
};

export const LANTERNS = {
  url: "https://slowlight.example.org/notes/lanterns-on-the-ridge",
  title: "Lanterns on the ridge road",
  html: `<html><head><title>Lanterns on the ridge road</title><meta name="author" content="Sample Author Two"></head><body><article><h1>Lanterns on the ridge road</h1>${Array.from(
    { length: 9 },
    (_, i) =>
      paragraph(
        `Lantern ${i + 1} on the ridge road was trimmed by a different household each week, and the notebook that passed between them recorded how long the oil lasted, how far the light reached, and which neighbour had walked out in the rain to relight it. Measurement and care were the same task there.`,
      ),
  ).join("")}</article></body></html>`,
};

export const SEEDS = {
  url: "https://fieldnotes.example.net/2026/a-drawer-of-seeds",
  title: "A drawer of seeds",
  html: `<html><head><title>A drawer of seeds</title></head><body><article><h1>A drawer of seeds</h1>${Array.from(
    { length: 7 },
    (_, i) =>
      paragraph(
        `Packet ${i + 1} in the drawer carries a date, a field and one sentence of doubt. The gardener who labelled it wanted the next gardener to know what had failed, since a packet that only lists success teaches nothing about the soil it came from.`,
      ),
  ).join("")}</article></body></html>`,
};

export const CHAPTERS = [
  {
    title: "Leaving the valley",
    chapter: "Part one",
    summary: "The surveyors leave the valley with a map they do not trust.",
  },
  {
    title: "The unmarked bridge",
    chapter: "Part one",
    summary: "A bridge that is missing from the map changes the route.",
  },
  { title: "Winter quarters", chapter: "Part two", summary: null },
].map(({ title, chapter, summary }, index) => {
  const lines = Array.from(
    { length: 6 },
    (_, i) =>
      `In section ${i + 1} of this part the surveyors compare the path under their feet with the line on the paper, and they correct the paper. ${title} is the name they give to the day they stop correcting the path.`,
  );
  return {
    index,
    title,
    chapter,
    summary,
    content: lines.join("\n\n"),
    contentHtml: lines.map(paragraph).join(""),
    wordCount: lines.join(" ").split(/\s+/).length,
    estimatedReadMinutes: 3 + index,
  };
});

export const verse = (book: string, chapter: number, number: number) =>
  `Invented line ${number} of chapter ${chapter} in ${book}, written for tests.`;
