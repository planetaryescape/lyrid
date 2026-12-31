import { describe, expect, it } from "vitest";
import {
  chatgptModel,
  MODEL_ROLES,
  modelChain,
  READING_PANEL,
} from "./providers";

describe("reading model preference", () => {
  const astra = chatgptModel("gpt-6.3-astra", "GPT-6.3 Astra");
  const sol = chatgptModel("gpt-6.2-sol", "GPT-6.2 Sol");
  const providers = ["openrouter", "chatgpt"] as const;
  it("preserves a chosen panel when the reader also connects Astra", () => {
    expect(
      modelChain(READING_PANEL.id, "annotations", providers, [astra])[0],
    ).toEqual(READING_PANEL.editors[0]);
    expect(
      modelChain(READING_PANEL.id, "annotations", ["chatgpt"], [astra]),
    ).toEqual([astra]);
  });

  it.each(MODEL_ROLES)(
    "uses only listed models for %s and keeps explicit choices",
    (role) => {
      expect(modelChain(undefined, role, providers, [sol, astra])).toEqual([
        astra,
        sol,
      ]);
      const luna = chatgptModel("gpt-6-luna", "GPT-6 Luna");
      expect(
        modelChain(undefined, role, providers, [sol]).map((model) => model.id),
      ).toEqual([sol.id, "openrouter:anthropic/claude-sonnet-5.5"]);
      expect(
        modelChain(undefined, role, providers, [luna, astra, sol]),
      ).toEqual([astra, sol]);
      expect(
        modelChain("chatgpt:retired", role, providers, [luna, sol]),
      ).toEqual([sol, luna]);
      expect(
        modelChain(undefined, role, ["openrouter"], [astra]),
      ).not.toContainEqual(astra);
      expect(modelChain(sol.id, role, providers, [astra, sol])).toEqual([
        sol,
        astra,
      ]);
      expect(
        modelChain(astra.id, role, ["chatgpt"], [astra], "capped"),
      ).toEqual([]);
      expect(modelChain(astra.id, role, providers, [astra], "capped")).toEqual(
        [],
      );
      expect(modelChain(astra.id, role, ["openrouter"], [], "capped")).toEqual(
        [],
      );
      const choice = "openrouter:anthropic/claude-haiku-5.5";
      expect(
        modelChain(choice, role, providers, [sol, astra]).map(
          (model) => model.id,
        ),
      ).toEqual(["openrouter:anthropic/claude-haiku-5.5", astra.id]);
      expect(
        modelChain(undefined, role, providers, [astra], "capped")[0].provider,
      ).toBe("openrouter");
    },
  );
});
