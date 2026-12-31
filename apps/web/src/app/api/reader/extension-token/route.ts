import { api } from "@lyrid/backend/convex/_generated/api";
import { ConvexHttpClient } from "convex/browser";
import { ConvexError } from "convex/values";
import { getToken } from "@/lib/auth-server";

const TOKEN_NAME = "Chrome extension";
const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function POST(request: Request) {
  if (request.headers.get("x-marginalia-extension") !== "connect") {
    return new Response("Not found", { status: 404, headers: NO_STORE });
  }
  const token = await getToken().catch(() => undefined);
  if (!token) {
    return Response.json(
      { code: "unauthorized" },
      { status: 401, headers: NO_STORE },
    );
  }
  const url = process.env.NEXT_PUBLIC_CONVEX_URL;
  if (!url) {
    return Response.json(
      { code: "unavailable" },
      { status: 503, headers: NO_STORE },
    );
  }
  const client = new ConvexHttpClient(url);
  client.setAuth(token);
  try {
    const created = await client.action(api.apiTokens.create, {
      name: TOKEN_NAME,
      reading: true,
    });
    return Response.json({ token: created.token }, { headers: NO_STORE });
  } catch (error) {
    return Response.json(
      {
        code: "failed",
        error:
          error instanceof ConvexError && typeof error.data === "string"
            ? error.data
            : "Couldn't create a token. Try again.",
      },
      { status: 409, headers: NO_STORE },
    );
  }
}
