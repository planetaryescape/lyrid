import { api } from "@marginalia/backend/convex/_generated/api";
import { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { getToken } from "@/lib/auth-server";

const TOKEN_NAME = "Chrome extension";

/**
 * Gives the Chromium extension a personal API token for the reader who is
 * signed in here, so they never copy one by hand. The extension must send its
 * own header: a web page cannot, because the browser would require CORS.
 */
export async function POST(request: Request) {
  if (request.headers.get("x-marginalia-extension") !== "connect")
    return new Response("Not found", { status: 404 });
  const token = await getToken().catch(() => undefined);
  if (!token) return Response.json({ code: "unauthorized" }, { status: 401 });
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) return Response.json({ code: "unavailable" }, { status: 503 });
  const client = new ConvexHttpClient(url);
  client.setAuth(token);
  try {
    const created = await client.action(api.apiTokens.create, {
      name: TOKEN_NAME,
    });
    return Response.json(
      { token: created.token },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return Response.json(
      {
        code: "failed",
        error:
          error instanceof ConvexError && typeof error.data === "string"
            ? error.data
            : "Couldn't create a token. Try again.",
      },
      { status: 409 },
    );
  }
}
