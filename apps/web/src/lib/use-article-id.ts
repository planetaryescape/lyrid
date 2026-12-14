import { useParams, usePathname } from "next/navigation";

const READ_PATH = /^\/read\/([^/]+)\/?$/;

export function useArticleId(): string {
  const { articleId } = useParams<{ articleId: string }>();
  const pathname = usePathname();
  return READ_PATH.exec(pathname ?? "")?.[1] ?? articleId;
}
