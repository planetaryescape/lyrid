import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { parseMarginaliaImport } from "./engineAdapter";

describe("Marginalia engine resource profile", () => {
  it("packs a large chapter without changing word or combined-byte limits", async () => {
    const bytes = zipSync(
      {
        mimetype: strToU8("application/epub+zip"),
        "META-INF/container.xml": strToU8(
          '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OPS/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
        ),
        "OPS/package.opf": strToU8(
          '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book">generated-budget-book</dc:identifier><dc:title>Generated budget book</dc:title><dc:language>en</dc:language></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>',
        ),
        "OPS/chapter.xhtml": strToU8(
          `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Generated</title></head><body>${"<p>reader</p>".repeat(6000)}</body></html>`,
        ),
      },
      { level: 0 },
    );
    const result = await parseMarginaliaImport(bytes);
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("Generated large chapter was refused.");
    expect(result.value.units.length).toBeGreaterThan(1);
    expect(
      result.value.units.reduce((total, unit) => total + unit.wordCount, 0),
    ).toBe(6000);
    for (const unit of result.value.units) {
      expect(unit.wordCount).toBeLessThanOrEqual(4000);
      expect(
        strToU8(unit.content).length + strToU8(unit.contentHtml).length,
      ).toBeLessThanOrEqual(400_000);
    }
  }, 15_000);
});
