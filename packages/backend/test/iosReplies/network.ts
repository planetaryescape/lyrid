import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { vi } from "vitest";
import { verse } from "./text";

export const CHATGPT_CLIENT = "app_sample_client";
export const YOUVERSION_VERSION = 4242;

type Request = { url: URL; method: string; body: string; init?: RequestInit };

const THEMES = [
  ["gauge", "measure", "number", "needle", "instrument", "metric"],
  ["harbour", "keeper", "lock", "barge", "quay", "tide"],
  ["care", "lantern", "neighbour", "household", "trimmed"],
  ["seed", "packet", "gardener", "soil", "drawer"],
  ["map", "surveyor", "bridge", "valley", "route"],
];

export function embedding(text: string) {
  const words = text.toLowerCase();
  const vector = new Array<number>(1536).fill(0);
  vector[0] = 0.4;
  THEMES.forEach((theme, i) => {
    const hits = theme.filter((word) => words.includes(word)).length;
    vector[i + 1] = Math.min(hits, 3) / 3;
  });
  const size = Math.hypot(...vector);
  return vector.map((value) => value / size);
}

const stream = (text: string) =>
  new Response(
    `${(text.match(/\S+\s*/g) ?? [])
      .map(
        (content) =>
          `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
      )
      .join("")}data: [DONE]\n\n`,
    { headers: { "Content-Type": "text/event-stream" } },
  );

export async function network(
  reader: (path: string, init?: RequestInit) => Promise<Response>,
) {
  const { publicKey, privateKey } = await generateKeyPair("RS256", {
    extractable: true,
  });
  const jwk = { ...(await exportJWK(publicKey)), kid: "sample", alg: "RS256" };
  const state = { nonce: "", answer: "", matches: [] as object[] };

  async function token() {
    const id = await new SignJWT({
      nonce: state.nonce,
      email: "plan@example.com",
    })
      .setProtectedHeader({ alg: "RS256", kid: "sample" })
      .setIssuer("https://auth.openai.com")
      .setAudience(CHATGPT_CLIENT)
      .setSubject("sample-subject")
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(privateKey);
    return Response.json({
      access_token: "sample-access-token-0001",
      refresh_token: "sample-refresh-token-0001",
      id_token: id,
      token_type: "Bearer",
      expires_in: 3600,
      scope:
        "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
    });
  }

  function model({ url, body }: Request) {
    if (url.pathname.endsWith("/embeddings")) {
      const { input } = JSON.parse(body) as { input: string | string[] };
      return Response.json({
        data: [input].flat().map((text, index) => ({
          index,
          embedding: embedding(text),
        })),
      });
    }
    if (url.pathname.endsWith("/audio/speech"))
      return new Response(new Uint8Array([73, 68, 51, 4, 0, 0, 0, 0, 0, 21]), {
        headers: { "Content-Type": "audio/mpeg" },
      });
    if (url.pathname.endsWith("/chat/completions")) {
      if ((JSON.parse(body) as { stream?: boolean }).stream)
        return stream(state.answer);
      return Response.json({
        choices: [
          {
            message: { content: JSON.stringify({ matches: state.matches }) },
            finish_reason: "stop",
          },
        ],
      });
    }
    return Response.json({ data: {} });
  }

  function scripture({ url }: Request) {
    const [book, chapter] = url.pathname.split("/").slice(-2);
    return Response.json({
      translation: { identifier: "web" },
      verses: Array.from({ length: 6 }, (_, i) => ({
        book_id: book,
        chapter: Number(chapter),
        verse: i + 1,
        text: verse(book, Number(chapter), i + 1),
      })),
    });
  }

  function youVersion({ url }: Request) {
    const edition = {
      id: YOUVERSION_VERSION,
      title: "Sample Study Edition",
      abbreviation: "SSE",
      language_tag: "en",
      copyright: "Invented for tests",
    };
    if (url.pathname.endsWith("/stylesheet"))
      return new Response("p { margin: 0 }", {
        headers: { "Content-Type": "text/css" },
      });
    if (url.pathname.includes("/passages/")) {
      const id = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      return Response.json({
        id,
        reference: "John 1:1-4",
        content: [1, 2, 3, 4]
          .map(
            (number) =>
              `<p><span class="yv-v" v="${number}"></span><span class="yv-vlbl">${number}</span>${verse("JHN", 1, number)}</p>`,
          )
          .join(""),
      });
    }
    return url.pathname.endsWith("/bibles")
      ? Response.json({ data: [edition] })
      : Response.json(edition);
  }

  function source({ url }: Request) {
    if (url.pathname.endsWith("/43.content.json"))
      return Response.json([
        {
          content_id: "sample-note-1",
          reference_id: 43001001,
          version: "sample-v1",
          title: "A repeated opening",
          media_type: "Text",
          index_reference: "John 1:1",
          language: "eng",
          review_level: "reviewed",
          content:
            '<p>An invented note about the opening line.</p><data class="bible-ref" data-start-ref="45008001" data-end-ref="45008001">Romans 8:1</data>',
          associations: {
            passage: [
              {
                start_ref_usfm: "JHN 1:1",
                end_ref_usfm: "JHN 1:1",
                start_ref: "43001001",
                end_ref: "43001001",
              },
            ],
          },
        },
      ]);
    if (url.pathname.endsWith("/JOH.csv"))
      return new Response(
        "chapter,verse,text\n1,1,λογος 3056 {N-NSM}\n1,2,λογος 3056 {N-NSM}\n",
      );
    if (url.pathname.endsWith("strongs-dictionary.xhtml"))
      return new Response(
        '<li id="nt:3056"><i>λόγος</i> A word (invented entry).</li>',
      );
    return null;
  }

  function definition({ url }: Request) {
    const word = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
    return Response.json([
      {
        word,
        phonetic: "/sɪl/",
        meanings: [
          {
            partOfSpeech: "noun",
            definitions: [
              {
                definition: "The raised floor at the gate of a lock.",
                example: "The barge touched the sill.",
              },
            ],
          },
        ],
        license: {
          name: "CC BY-SA 3.0",
          url: "https://creativecommons.org/licenses/by-sa/3.0",
        },
        sourceUrls: [`https://en.wiktionary.org/wiki/${word}`],
      },
    ]);
  }

  const answer = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const address = input instanceof Request ? input.url : String(input);
      if (address.startsWith("/api/reader/"))
        return reader(address.replace("/api/reader/", "/api/"), init);
      const url = new URL(address);
      const request: Request = {
        url,
        method: init?.method ?? "GET",
        body: init?.body ? String(init.body) : "",
        init,
      };
      if (url.hostname === "openrouter.ai") return model(request);
      if (url.hostname === "bible-api.com") return scripture(request);
      if (url.hostname === "api.youversion.com") return youVersion(request);
      if (url.hostname === "api.dictionaryapi.dev") return definition(request);
      if (url.hostname === "readwise.io")
        return new Response(null, { status: 204 });
      if (url.pathname.endsWith("/oauth/token")) return token();
      if (url.pathname.endsWith("/oauth/revoke")) return new Response(null);
      if (url.pathname.endsWith("/jwks.json"))
        return Response.json({ keys: [jwk] });
      if (url.href === "https://api.openai.com/v1/models")
        return Response.json({
          models: [
            { slug: "gpt-6-luna", display_name: "Luna", visibility: "list" },
          ],
        });
      const found = source(request);
      if (found) return found;
      throw new Error(`Unexpected request to ${url.href}`);
    },
  );
  vi.stubGlobal("fetch", answer);
  return state;
}
