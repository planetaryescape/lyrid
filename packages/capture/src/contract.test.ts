import { describe, expect, test } from "bun:test";
import article from "../fixtures/article.json";
import invalid from "../fixtures/invalid-articles.json";
import responses from "../fixtures/responses.json";
import {
  articleSchema,
  parseReaderOrigin,
  receiptSchema,
  safeReadUrl,
} from "./contract";

describe("shared personal API fixtures", () => {
  test("the extracted article fixtures implement the documented personal API", () => {
    expect(articleSchema.parse(article)).toEqual(article);
    for (const value of invalid) {
      expect(articleSchema.safeParse(value).success).toBe(false);
    }
    expect(
      articleSchema.safeParse({ ...article, html: "é".repeat(1_000_000) })
        .success,
    ).toBe(false);
  });

  test("created and replayed receipts only open the configured reader", () => {
    for (const response of responses.filter((value) => value.status < 300)) {
      const receipt = receiptSchema.parse(response.body);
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
      receiptSchema.safeParse({
        articleId: "x",
        created: true,
        readUrl: "javascript:alert(1)",
      }).success,
    ).toBe(false);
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
