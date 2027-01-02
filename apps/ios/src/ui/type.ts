export const serif = "ui-serif";
export const readingFonts = {
  literata: "Literata",
  atkinson: "Atkinson Hyperlegible",
} as const;

export const type = {
  question: {
    fontFamily: serif,
    fontSize: 46,
    fontWeight: "300",
    letterSpacing: -0.8,
  },
  largeTitle: {
    fontFamily: serif,
    fontSize: 36,
    fontWeight: "300",
    letterSpacing: -0.6,
  },
  numeral: { fontFamily: serif, fontSize: 34 },
  heading: { fontFamily: serif, fontSize: 26 },
  title2: { fontFamily: serif, fontSize: 22 },
  rowTitle: { fontFamily: serif, fontSize: 20, fontWeight: "600" },
  headline: { fontSize: 17, fontWeight: "600" },
  body: { fontSize: 17, lineHeight: 22 },
  subheadline: { fontSize: 15, lineHeight: 20 },
  button: { fontSize: 15, fontWeight: "500" },
  footnote: { fontSize: 13, lineHeight: 18 },
  label: {
    fontSize: 12,
    fontWeight: "500",
    letterSpacing: 0.9,
    textTransform: "uppercase",
  },
  caption: { fontSize: 12 },
} as const;
