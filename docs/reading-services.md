# Read locally or connect a model, a voice and a reading list

On iPhone and iPad, you can paste text, open a PDF, listen and write notes without signing in. For a flight, [download what you want to read and try an offline question](../apps/ios/README.md). The web reader needs an account. The hosted library uses a Lyrid passkey or password. Connecting ChatGPT gives that library access to eligible models on your plan.

## The page stays in place while you ask

Select the second “bass” in “He caught a bass. She played the bass.” Choose **Define**, then ask which verb gives the meaning away. A good answer picks “played”. Select the first occurrence and the clue changes to “caught”. Reopen the answer and check which word is marked.

On iPhone and iPad, **Define** keeps the word on the same paper, underlined in its sentence. The app carries [Open English Wordnet](https://en-word.net/downloads) for offline lookup. Browse other meanings without a model. In the margin, select the word and choose **Define in context**.

On the web, if a model cannot answer, the reader checks the [same dictionary](../apps/web/public/dictionary/OpenEnglishWordnet.txt). The first lookup needs an 8.2 MB download. The [file request](../apps/web/src/lib/english-dictionary.ts) omits cookies, the referring article and the word. The browser may clear this file. On iPhone and iPad, the dictionary comes with the app.

Nearby words help sort [dictionary entries](../scripts/wordnet/associations.ts). The app learns these clues from Wordnet definitions and examples. Where the clues favour one pronunciation, the others sit under **Other meanings**. The dictionary can still choose the wrong meaning. It does not need a model or a provider key.

An AI definition goes into the reader’s dictionary. Online AI definitions for the operator’s own account can also use dictionaryapi.dev. That service receives a single English headword. For other readers, the app skips that request. Other replies stay temporary until the reader chooses **Keep**. Notes stay separate from generated answers. On iOS, suggestions in the margin use the device model. Switch them off in **Settings → AI services → Ask and Define**. A suggestion can ask about a detail in a scene without treating the scene as an argument.

The design follows the emphasis on control in [Apple’s design session](https://developer.apple.com/videos/play/wwdc2026/250/). The [Apple Books flow](https://mobbin.com/flows/f0ac329b-9d7f-4293-971b-ea8247b26bf2) informed the compact chapter control. [Readwise’s contextual lookup](https://docs.readwise.io/reader/guides/ghostreader/quick-lookup) and [follow-up chat](https://docs.readwise.io/reader/guides/ghostreader/chat) informed the path from a word to a question. A passage question starts with the selected words. A whole-book question can draw on later chapters, so avoid that option if you want to avoid spoilers.

## Automatic uses the models the reader can reach

On iOS, **Settings → AI services → Continue with ChatGPT** connects your plan directly on that device. **Use plan for margin suggestions** asks separately before the app sends text as you read. The [hosted website](issues/chatgpt-plan-approval.md) cannot use that connection.

- Choose a reading model or leave **Auto** on. It tries [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) first when [the plan lists it](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). The [native reader](../apps/ios/Desk/PlanSession.swift) can try up to three eligible models before a reply starts. A [usage limit](https://developers.openai.com/siwc/token-sharing-open-source/errors-and-recovery) pauses the plan. Check **Manage usage** before tapping **Try again**.
- To use paid services, choose **Other reading services**. Open **Settings → Reading services** on the device or **Settings → AI and voices** on the web. Allow a provider to process reading text. Connecting a key can start indexing and annotations for waiting items. Check usage before connecting a large library. The [router](../packages/backend/convex/lib/router.ts) can use another eligible key if the first service fails before an answer starts.
- A safety refusal ends the request. Lyrid keeps earlier answers and lets you ask a different question. **Report an answer** opens a menu with the support address. You choose what to include in the email.
- If a connection fails before the reply begins, the native reader can try the installed [Gemma 4 E2B](https://developers.google.com/edge/litert-lm/models/gemma-4), then Apple Intelligence. The optional [model file](https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/blob/0cf3bf1bda4b23e529296ca85ea8ba97807e027c/README.md) is 2,588,147,712 bytes. The [installer](../apps/ios/Desk/OfflineModels.swift) checks for space, verifies the length and SHA-256 digest and asks a test question. You can pause the download. If the link expires, start a new download. After a memory warning, run **Check offline reading** before using Gemma again.
- In supported browsers, **Reading settings → Answers → Offline answers** offers a separate [Gemma 4 E2B download](https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/blob/ee5aff3ceb300961612fa38b314dd4ff8dfabea0/README.md). The [installer](../apps/web/src/lib/answer-download.ts) checks all 2,340,870,772 bytes against a pinned SHA-256 digest, including any part you already downloaded. A [worker](../apps/web/src/lib/answer-worker.ts) uses [LiteRT-LM and WebGPU](https://developers.google.com/edge/litert-lm/js) to try a question before it reports **Ready offline**. Questions try this download first when the library is offline or online options fail before a reply starts. If needed, the reader then tries a model the browser already has through the [Prompt API](https://developer.chrome.com/docs/ai/prompt-api).
- On iPhone and iPad, **Settings → AI services → Ask and Define → This device only** keeps requests local. **Ask your library** searches downloads. Topic search and advance annotation requests from the desk are off. Title and text search still reach Lyrid for account articles. Your account voice and automatic library processing have separate controls.
- For annotations, the optional [three-model panel](../packages/backend/convex/lib/readingPanel.ts) uses OpenRouter for all three readers and the editor. It normally costs four calls per article or chapter. Selecting it overrides **Automatic**.
- Local answers use excerpts. Local conversation history stays off the account model. For account articles, the dictionary and answers you keep sync to your library. Guest notes stay on the device.
- Semantic search requires an OpenAI or OpenRouter embedding key. Web search requires an OpenRouter model. Scripture Deep Study and narration preparation require enforceable output limits. Deep Study needs a compatible key. [Speech can read the source](listen/narration-preparation.md) without a separate text model.

## Compare voices on the same words

On iOS, open **Device voice** or **Account voice** in **Settings → Voices**. Tap the speaker beside a name to compare the same two sentences at your chosen speed. Tap a name to use that voice. In a web article, open **Reading settings → Voices**. Choose **Download all four voices** to save about 71 MB without playing audio, or start listening to download as you go. Before a flight, look for **English voices are ready offline** in the browser you plan to use. If you clear site data, download them again. Choose a name to keep that voice. During playback, choose **Change voice** to switch. Account previews may cost money.

| Connection | What to try | Estimated speech cost per hour |
| --- | --- | --- |
| Free English voices | Automatic uses Maeve for English. Compare Hugh, Zoey and Miles. All four come with the iOS app. | No provider charge |
| Installed voice | For other languages, iOS looks for a matching voice. Download higher quality voices in system Settings. | No provider charge |
| [OpenRouter](https://openrouter.ai/api/v1/audio/speech/models) | Kokoro Heart is the default paid voice. Try Emma or George for British English. Grok and Deepgram are also available. | About $0.05 for Kokoro |
| [Grok](https://docs.grok.com/developers/model-capabilities/audio/text-to-speech) | With xAI, compare Orion and Lux. Eve and Leo also work through OpenRouter. | About $0.81 at [list price](https://docs.grok.com/cookbook/examples/article-to-read-along) |
| [Deepgram](https://deepgram.com/pricing) | Compare [Aura-2](https://developers.deepgram.com/docs/tts-models) with [Flux](https://developers.deepgram.com/docs/flux-tts/voices). Hendrik speaks South African English. Elmarie speaks English with an Afrikaans accent. | About $1.62 for Aura-2 or $2.43 for Flux |
| OpenAI-compatible speech | Select an approved base URL. Enter the service’s model, voice and key. **Test and save key** prepares a fixed sample. Press Play to hear it. | Check the provider |

Estimates use 54,000 characters per hour at the rates checked on 13 December 2026. Speed, language, provider, samples, preloading and text preparation affect the bill. The web player can send up to three clips ahead. On iPhone and iPad, an account voice can prepare up to four clips ahead. A bundled voice prepares one clip ahead on the device. You can incur charges for a clip you never hear. The ChatGPT sign-in covers text inference. Speech uses a separate connection. OpenAI has [announced the retirement of its older speech models](https://developers.openai.com/api/docs/guides/text-to-speech) for 6 January 2027.

If the network drops, choose **Use device voice** in the web player or **Use Device voice** in the iOS player menu. The voice repeats the interrupted clip so you can pick up a long paragraph. On iOS, installed system voices can highlight each word. For the four bundled voices and for recorded clips, the page follows the sentence using an estimate from elapsed audio time.

## Choose how to bring in your reading list

Open **Sources**. On iPhone and iPad, choose **Import a reading list** and sign in to your library in the browser. For an export, choose **Reading lists → Choose export**. Review the selected links, folder and optional notes before saving. The browser reads the file locally. Lyrid sends selected entries to your account, fetches each article from its publisher and can send text to a connected search service for indexing. The original list stays intact.

| Source | What works |
| --- | --- |
| [Readwise Reader](https://readwise.io/reader_api) | Connect for sync. Reading actions and highlights can write back. For a one-time import, choose the [document CSV](https://docs.readwise.io/reader/docs/faqs/exporting). |
| [Instapaper](https://www.instapaper.com/developers/overview/authentication) | Connect, then preview Home, Liked or Archive. Choose **Show folders** to pick a folder. Only selected links enter the library. You can also import CSV. |
| [Pocket](https://support.mozilla.org/en-US/kb/future-of-pocket) | Mozilla closed Pocket on 8 July 2025 and disabled exports on 12 November 2025. Use an earlier HTML, CSV or multipart ZIP export. |
| [Raindrop.io](https://help.raindrop.io/export) and [Safari](https://developer.apple.com/documentation/safariservices/importing-data-exported-from-safari) | Choose a bookmarks HTML file or Raindrop CSV. Export bookmarks separately from passwords. |
| [GoodLinks](https://rwblickhan.org/newsletters/bookmarks/#goodlinks), [Karakeep](https://github.com/karakeep-app/karakeep/blob/7e5d87b0fb374492f11983385f5d2826f45cbf48/packages/shared/import-export/exporters.ts) and [Omnivore](https://github.com/omnivore-app/omnivore/blob/bc8edc97a36008f1c77a3f278fcb75a6ae4a9373/packages/api/src/jobs/export.ts) | Choose a JSON export or Omnivore metadata ZIP. |
| [Matter](https://www.getmatter.com/updates/own-your-data) and other readers | Choose a CSV with a URL column, a tab-separated list or one web link per line. Check the preview. The Matter check used a sample CSV. |

The [file reader](../apps/web/src/lib/reading-list-file.ts) accepts up to 50,000 entries and 128 MiB per file. A ZIP must contain one recognised list. It can have up to 200 parts totalling 48 MiB after extraction. Select a single file if the ZIP has several lists.

The [importer](../packages/backend/convex/readingList.ts) saves eight links per batch and skips existing articles. It keeps available titles, authors, dates, folders and tags. Select notes and archived articles to include them. If you preview Instapaper’s **Archive**, the importer includes archived articles by default. If you stop while previewing, choose the file or list again. Once a batch has saved, choose **Continue import** to resume with the remaining links. If you close the preview, reopen the file and check your choices again. Open **Saved** to find new articles. A missing or restricted publisher page may leave only the link. Use the separate [Apple Books importer](apple-books-import.md) for books and highlights.

## Operators control which connections are available

Set these values on the Convex deployment. Keep secrets off the web client. [Development setup](development.md) covers encryption and [operations](operations.md#chatgpt-plan) covers registration. Deploy matching backend and web changes before testing the native connection.

| Setting | What it controls |
| --- | --- |
| `PROVIDER_KEYS_ENCRYPTION_KEY` | A base64-encoded 32-byte key protects each reader’s saved credentials. Changing it requires reconnection. |
| `AI_APPROVED_PROVIDERS` | Comma-separated names from `openrouter`, `openai`, `anthropic` and `chatgpt`. |
| `CHATGPT_PLAN_ENABLED`, `CHATGPT_CLIENT_ID`, `CHATGPT_REDIRECT_URI` | Local web development only. The server checks for a loopback address. The iOS app connects directly and needs none of these. |
| `SPEECH_APPROVED_PROVIDERS` | Comma-separated `openrouter`, `xai`, `deepgram` or exact compatible base URLs. OpenRouter needs approval in both lists. |
| `SPEECH_COMPATIBLE_BASE_URLS` | Comma-separated HTTPS bases without credentials, queries or fragments. Use a base such as `https://speech.example.com/v1`. Lyrid appends `/audio/speech` and expects an MP3 response. Every account, including the owner, must choose a listed base. |
| `READWISE_APPROVED` | Set to `true` to enable Readwise for other readers. Check the [sync behaviour](operations.md#readwise-sync) first. |
| `INSTAPAPER_CLIENT_ID`, `INSTAPAPER_CLIENT_SECRET` and `SITE_URL` | Register `SITE_URL/api/instapaper/callback`. The owner can instead use a personal access token. For other readers, obtain [Instapaper’s approval](https://www.instapaper.com/developers/overview/authentication) for the application, then enable OAuth with `INSTAPAPER_APPROVED=true`. |

The hosted reader accepts keys for `openrouter`, `openai` and `anthropic`, and speech from `openrouter`, `xai` and `deepgram`. The owner of an installation can use the same services without approval. To stop other readers from using their connections, remove the provider from the list. Their saved keys stay, and Lyrid does not use them.

Without a text provider, a reader on the website sees a short note above each article and a **Connect a service** button where a feature needs one. See [the reader guide](reader-guide.md#choose-an-article).

Leave approvals empty or false for other readers until the operator has checked the relevant contracts, sensitive data terms and downstream services. Apps that use a model router must check the providers it can select. Permission from the reader is a separate step. A previously saved key requires **Allow this key**. Old ChatGPT grants require a new sign-in. A reader can remove a disabled connection.

Before opening access, run the [App Store checks](app-store-review.md). Check actual provider availability, billing, retention and revocation with disposable accounts. Automated provider checks use fixtures. They do not establish production entitlements or voice quality.
