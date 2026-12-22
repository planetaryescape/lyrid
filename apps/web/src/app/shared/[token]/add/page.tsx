import type { Metadata } from "next";
import { AddSharedPage } from "@/components/add-shared-page";

export const metadata: Metadata = {
  title: "Add an article · Lyrid",
  robots: { index: false, follow: false },
};

export default async function AddPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return <AddSharedPage token={token} />;
}
