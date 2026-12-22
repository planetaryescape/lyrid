import { api } from "@lyrid/backend/convex/_generated/api";
import { fetchQuery } from "convex/nextjs";
import type { Metadata } from "next";
import { SharedReader } from "@/components/shared-reader";

type Props = { params: Promise<{ token: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { token } = await params;
  const card = await fetchQuery(api.shares.card, { token }).catch(() => null);
  const title = card ? `${card.title} · Lyrid` : "Shared article · Lyrid";
  const description = card?.excerpt ?? "An article shared from Lyrid.";
  return {
    title,
    description,
    robots: { index: false, follow: false },
    openGraph: {
      title: card?.title ?? title,
      description,
      siteName: "Lyrid",
      type: "article",
    },
  };
}

export default async function SharedPage({ params }: Props) {
  const { token } = await params;
  return <SharedReader token={token} />;
}
