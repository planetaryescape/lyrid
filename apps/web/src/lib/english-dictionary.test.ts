import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";

const file = readFileSync(
  new URL("../../public/dictionary/english-2026.tsv.gz", import.meta.url),
);

const archiveURL = `/dictionary/english-2026.tsv.gz?v=${createHash("sha256").update(file).digest("hex").slice(0, 12)}`;

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
});

describe("Open English Wordnet", () => {
  it("shares one public file and keeps a reader’s words out of the request", async () => {
    const download = vi.fn(async () => new Response(new Uint8Array(file)));
    vi.stubGlobal("fetch", download);
    const { englishMeanings } = await import("./english-dictionary");
    const [fish, caught, absent] = await Promise.all([
      englishMeanings("“Bass.”"),
      englishMeanings("caught"),
      englishMeanings("played the bass"),
    ]);
    const later = await englishMeanings("bank");
    expect(later.length).toBeGreaterThan(1);
    expect(download).toHaveBeenCalledOnce();
    expect(download).toHaveBeenCalledWith(archiveURL, {
      cache: "force-cache",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    expect(new Set(fish.map((entry) => entry.sound))).toEqual(
      new Set(["beɪs", "bæs"]),
    );
    expect(
      fish.some(
        (entry) => entry.part === "noun" && entry.definition.includes("fish"),
      ),
    ).toBe(true);
    expect(
      caught.some((entry) => entry.base === "catch" && entry.part === "verb"),
    ).toBe(true);
    expect(absent).toEqual([]);
  }, 30000);

  it("uses clues around the selected word without sending the sentence", async () => {
    const download = vi.fn(async () => new Response(new Uint8Array(file)));
    vi.stubGlobal("fetch", download);
    const line = "I caught a bass while you played the bass.";
    const { englishMeanings } = await import("./english-dictionary");
    const [fish, music, river, loan, played] = await Promise.all([
      englishMeanings("bass", line, line.indexOf("bass")),
      englishMeanings("bass", line, line.lastIndexOf("bass")),
      englishMeanings("bank", "We sat on the bank beside the water."),
      englishMeanings("bank", "The bank lent me money."),
      englishMeanings("bass", "She played the bass.", 15),
    ]);
    expect(fish[0].definition).toContain("spiny-finned fishes");
    expect(fish[0].definition).not.toContain("flesh");
    expect(music[0].definition).toContain("musical instruments");
    expect(played[0]).toEqual(music[0]);
    const quote = "A bass swam, and I played the “bass.”";
    const [quoted] = await englishMeanings(
      "“bass.”",
      quote,
      quote.indexOf("“"),
    );
    expect(quoted.definition).toBe(music[0].definition);
    for (const [term, sentence, clue] of [
      ["spring", "Water rose from the spring.", "water"],
      ["down", "The pillow was filled with down.", "feathers"],
      ["bark", "The tree lost its bark.", "covering"],
      ["light", "Turn off the light.", "illumination"],
    ]) {
      const [first] = await englishMeanings(term, sentence);
      expect.soft(first.definition, sentence).toContain(clue);
    }
    expect(river[0].definition).toContain("water");
    expect(loan[0].definition).toContain("financial");
    expect(download).toHaveBeenCalledExactlyOnceWith(archiveURL, {
      cache: "force-cache",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
  }, 30000);

  it("recovers from a failed download and handles a server that already decoded gzip", async () => {
    const download = vi
      .fn()
      .mockResolvedValueOnce(new Response("Unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(gunzipSync(file))));
    vi.stubGlobal("fetch", download);
    const { englishMeanings } = await import("./english-dictionary");
    await expect(englishMeanings("tarn")).rejects.toThrow(
      "Dictionary unavailable",
    );
    const meanings = await englishMeanings("TARN");
    expect(meanings.some((entry) => entry.definition.includes("lake"))).toBe(
      true,
    );
    expect(download).toHaveBeenCalledTimes(2);
  }, 30000);
});
