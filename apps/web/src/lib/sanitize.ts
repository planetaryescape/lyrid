"use client";
import DOMPurify, { type Config } from "dompurify";
import { useEffect, useState } from "react";

export const FORBID_ARTICLE_TAGS = [
  "style",
  "form",
  "input",
  "button",
  "select",
  "textarea",
];

let hooksRegistered = false;

function registerHooks() {
  if (hooksRegistered || typeof window === "undefined") return;
  if (typeof DOMPurify.addHook !== "function") return;
  hooksRegistered = true;
  DOMPurify.addHook("afterSanitizeAttributes", (node) => {
    const tag = node.tagName?.toUpperCase();
    if (tag === "A" && node.getAttribute("target") === "_blank") {
      node.setAttribute("rel", "noopener noreferrer");
    }
    if (tag === "IMG") {
      node.setAttribute("referrerpolicy", "no-referrer");
      node.setAttribute("loading", "lazy");
      node.setAttribute("decoding", "async");
    }
  });
}

export function sanitizeHtml(html: string, config?: Config): string {
  if (typeof window === "undefined") return "";
  registerHooks();
  const forbidTags = config?.FORBID_TAGS
    ? Array.from(new Set([...FORBID_ARTICLE_TAGS, ...config.FORBID_TAGS]))
    : FORBID_ARTICLE_TAGS;
  return DOMPurify.sanitize(html, {
    ...config,
    FORBID_TAGS: forbidTags,
    RETURN_TRUSTED_TYPE: false,
  }) as string;
}

export function useMounted(): boolean {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted;
}
