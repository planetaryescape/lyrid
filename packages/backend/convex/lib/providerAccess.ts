import { DEFAULT_USER_ID } from "./constants";
import { chatgptSignIn, type ModelProvider } from "./providers";

export function providerAllowed(
  userId: string,
  provider: ModelProvider,
): boolean {
  if (userId === DEFAULT_USER_ID) return true;
  return (
    process.env.AI_APPROVED_PROVIDERS?.split(",").some(
      (item) => item.trim() === provider,
    ) ?? false
  );
}

export function chatGPTAllowed(userId: string): boolean {
  return chatgptSignIn(userId) !== null && providerAllowed(userId, "chatgpt");
}
