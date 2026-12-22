import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "edge-runtime",
    env: {
      CONVEX_CLOUD_URL: "http://127.0.0.1:3210",
      SITE_URL: "https://reader.example.com",
      AI_APPROVED_PROVIDERS: "openrouter,openai,anthropic,chatgpt",
      SPEECH_APPROVED_PROVIDERS: "openrouter",
      READWISE_APPROVED: "true",
    },
    maxWorkers: Math.min(
      3,
      Math.max(1, Math.floor(availableParallelism() / 2)),
    ),
  },
});
