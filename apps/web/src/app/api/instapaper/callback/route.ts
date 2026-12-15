import { api } from "@marginalia/backend/convex/_generated/api";
import { fetchAuthAction, getToken } from "@/lib/auth-server";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  if (!state) return new Response("Not found", { status: 404 });
  let status = "expired";
  if (await getToken()) {
    try {
      status = await fetchAuthAction(api.instapaper.complete, {
        state,
        code: url.searchParams.get("code") ?? undefined,
        denied: url.searchParams.get("error") === "access_denied",
      });
    } catch {
      status = "failed";
    }
  }
  if (status === "unavailable")
    return new Response("Not found", { status: 404 });
  const sources = new URL("/feeds?section=reading-lists", url.origin);
  sources.searchParams.set("instapaper", status);
  return new Response(null, {
    status: 303,
    headers: {
      Location: sources.href,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    },
  });
}
