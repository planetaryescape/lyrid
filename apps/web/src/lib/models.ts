const MODEL_NAMES: Record<string, string> = {
  "gpt-6.2-astra": "GPT-6.2 Astra",
  "gpt-6.2-sol": "GPT-6.2 Sol",
  "device:ios": "On device · iOS",
  "device:browser": "On this device · Text only",
  "anthropic/claude-haiku-5.5": "Claude Haiku 5.5",
  "deepseek/deepseek-v4.1-flash": "DeepSeek V4.1 Flash",
  "openai/gpt-6-luna": "GPT-6 Luna",
  "anthropic/claude-sonnet-5.5": "Claude Sonnet 5.5",
  "~openai/gpt-terra-latest": "GPT Terra (latest)",
  "google/gemini-4-neon": "Gemini 4 Neon",
  "anthropic/claude-opus-5.5": "Claude Opus 5.5",
  "openai/gpt-6.3-astra": "GPT-6.3 Astra",
  "gpt-6-luna": "GPT-6 Luna",
  "gpt-6.1-sol": "GPT-6.1 Sol",
  "claude-haiku-5-5": "Claude Haiku 5.5",
  "gpt-6.3-astra": "GPT-6.3 Astra",
  "claude-sonnet-5-5": "Claude Sonnet 5.5",
  "claude-opus-5-5": "Claude Opus 5.5",
};

/** "openrouter:anthropic/claude-haiku-5.5" or "anthropic/claude-haiku-5.5" → "Claude Haiku 5.5" */
export function modelName(id: string): string {
  const bare = id.replace(/^(openrouter|openai|anthropic|chatgpt):/, "");
  return (
    MODEL_NAMES[bare] ??
    (bare.split("/").pop() ?? bare)
      .split("-")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ")
  );
}
