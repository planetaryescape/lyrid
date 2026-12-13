# ChatGPT plans need OpenAI's approval before anyone can connect one

Status: blocked on OpenAI. Raised 2026-12-13.

## What is true now

Sign in with ChatGPT is built (`packages/backend/convex/chatgpt.ts`). It is off in production: `CHATGPT_PLAN_ENABLED`, `CHATGPT_CLIENT_ID` and `CHATGPT_REDIRECT_URI` are not set on `stoic-hare-718`, and no reader has a connection. OpenAI models therefore run on the reader's OpenRouter or OpenAI key.

## What unblocks it

1. The owner applies for a hosted client through OpenAI's [interest form](https://openai.com/form/sign-in-with-chatgpt-interest/).
2. Set the three values in [operations](../operations.md#chatgpt-plan-off-by-default).
3. Connect a plan in Your account.

## What to change then

When a plan is connected and lists the same model, use the plan before the OpenRouter or OpenAI key for every OpenAI model, including GPT-6.3 Astra in the council of readers (`panel()` in `lib/router.ts`). Today a plan's models appear as separate choices and the council always uses OpenRouter. Check first that the plan adapter can return the council's structured answer within its output limit.
