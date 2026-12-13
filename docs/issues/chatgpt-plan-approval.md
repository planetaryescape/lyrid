# Other readers can't use their ChatGPT plans until OpenAI approves the hosted app

Status: waiting on OpenAI. Raised 2026-12-13. Application sent 2026-12-13.

## What is true now

OpenAI offers ChatGPT plan usage to open-source and self-hosted apps without an application, and to hosted apps through an [interest form](https://openai.com/form/sign-in-with-chatgpt-interest/). See [its overview](https://developers.openai.com/siwc/token-sharing-open-source), read on 2026-12-13.

Marginalia is open source and its owner runs the server, so the owner's own plan uses the first route. The owner connects it in the iPhone or iPad app. The server refuses every other reader. See [operations](../operations.md#chatgpt-plan).

reader.bhekani.com is a hosted app for every other reader, so they need the second route. The application was sent on 2026-12-13. OpenAI confirmed it and said it will get in touch if the app is a fit.

## What unblocks it

1. OpenAI approves the app and issues a client.
2. Set `CHATGPT_CLIENT_ID` and `CHATGPT_REDIRECT_URI` on the deployment. The browser sign-in then replaces the app's for every reader.
3. The owner signs in again when their connection expires. Until then, the server keeps refreshing it with the client it was issued to.
