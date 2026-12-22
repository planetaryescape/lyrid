# The hosted reader still needs OpenAI approval

OpenAI received Marginalia’s [application](https://openai.com/form/sign-in-with-chatgpt-interest/) on 13 December 2026 at 16:00 UTC. The confirmation said OpenAI would get in touch if the app was a fit. On 15 December, OpenAI’s [registration page](https://developers.openai.com/siwc/request-client-id) still directed commercial partners to the waitlist. Approval is unconfirmed. On 22 December, the page still offered access only to selected partners. The app registration page did not exist for the signed-in OpenAI organisation, and its mail held no reply to the application.

[Sign in with ChatGPT for websites](https://developers.openai.com/siwc/website) needs a registered partner. The [open-source route](https://developers.openai.com/siwc/token-sharing-open-source) lets the free native app connect a reader directly on their own device. That connection cannot run on the hosted server. The [terms](https://openai.com/policies/sign-in-with-chatgpt-terms/) cover where tokens and requests can go.

Before enabling the website, check what the issued client permits. Identity sign-in alone does not grant access to plan inference. Implement the approved flow, test consent, limits and disconnection with a separate reader, then update [operations](../operations.md#chatgpt-plan). The present server rejects hosted sign-in even for the owner.
