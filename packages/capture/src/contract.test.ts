import { describe, expect, test } from "bun:test";
import { Result, Schema } from "effect";
import article from "../fixtures/article.json";
import invalid from "../fixtures/invalid-articles.json";
import responses from "../fixtures/responses.json";
import {
  articleSchema,
  parseReaderOrigin,
  receiptSchema,
  safeReadUrl,
  strict,
} from "./contract";
import { readerAddress } from "./origin";

describe("shared personal API fixtures", () => {
  test("the extracted article fixtures implement the documented personal API", () => {
    expect(Schema.decodeUnknownSync(articleSchema)(article, strict)).toEqual(
      article,
    );
    for (const value of invalid) {
      expect(
        Result.isSuccess(
          Schema.decodeUnknownResult(articleSchema)(value, strict),
        ),
      ).toBe(false);
    }
    expect(
      Result.isSuccess(
        Schema.decodeUnknownResult(articleSchema)(
          { ...article, html: "é".repeat(1_000_000) },
          strict,
        ),
      ),
    ).toBe(false);
  });

  test("created and replayed receipts only open the configured reader", () => {
    for (const response of responses.filter((value) => value.status < 300)) {
      const receipt = Schema.decodeUnknownSync(receiptSchema)(
        response.body,
        strict,
      );
      expect(safeReadUrl(receipt, "https://reader.example.com")).toBe(
        receipt.readUrl,
      );
      expect(safeReadUrl(receipt, "https://other.example.com")).toBeNull();
      expect(
        safeReadUrl(
          { ...receipt, readUrl: "https://reader.example.com/read/other" },
          "https://reader.example.com",
        ),
      ).toBeNull();
    }
    expect(
      Result.isSuccess(
        Schema.decodeUnknownResult(receiptSchema)(
          {
            articleId: "x",
            created: true,
            readUrl: "javascript:alert(1)",
          },
          strict,
        ),
      ),
    ).toBe(false);
  });

  test("a server address takes readers to the web app on the selected port", () => {
    expect(readerAddress(" READ.Example.org:8443/ ")).toBe(
      "https://read.example.org:8443",
    );
    expect(readerAddress("https://read.example.org:443")).toBe(
      "https://read.example.org",
    );
    expect(readerAddress("https://[::1]:9443")).toBe("https://[::1]:9443");
    expect(readerAddress("http://localhost:3107")).toBe(
      "http://localhost:3107",
    );
    for (const value of [
      "not a website",
      "broken",
      "reader.convex.cloud",
      "https://reader.convex.site",
      "//example.org",
      "https://example.org:0",
      "user@reader.example.org",
      "https://example.org?#",
      "https://read.example.org/path/..",
      "https://a.example.org\\@b.example.org",
    ])
      expect(readerAddress(value)).toBeNull();
  });

  test("reader settings reject ambiguous or unsafe destinations", () => {
    expect(parseReaderOrigin("https://reader.example.com/")).toBe(
      "https://reader.example.com",
    );
    expect(parseReaderOrigin("http://127.0.0.1:34999")).toBe(
      "http://127.0.0.1:34999",
    );
    for (const value of [
      "http://reader.example.com",
      "https://user:pass@reader.example.com",
      "https://reader.example.com/api",
      "https://reader.example.com?token=x",
      "https://reader.example.com/#x",
      "file:///private",
      "https://*.example.com",
    ])
      expect(parseReaderOrigin(value)).toBeNull();
  });
});
