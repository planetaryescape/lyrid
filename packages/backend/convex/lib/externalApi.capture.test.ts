import { expect, test } from "vitest";
import article from "../../../capture/fixtures/article.json";
import invalid from "../../../capture/fixtures/invalid-articles.json";
import { externalArticleSchema } from "./externalApi";

test("shared capture fixtures stay compatible with the unchanged personal API", () => {
  expect(externalArticleSchema.parse(article)).toEqual(article);
  for (const value of invalid) {
    expect(externalArticleSchema.safeParse(value).success).toBe(false);
  }
});
