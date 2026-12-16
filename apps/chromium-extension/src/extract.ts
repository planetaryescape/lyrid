import { Readability } from "@mozilla/readability";
import type { SelectionQuote } from "./protocol";

const MAX_PDF_BYTES = 60 * 1024 * 1024;
const MAX_HIGHLIGHT_BYTES = 32_000;
const CHUNK_BYTES = 262_144;
const PORT_FALLBACK_MAX_BYTES = 25 * 1024 * 1024;
const url = location.href;
const opId =
  (globalThis as { __mrgCaptureOpId?: string }).__mrgCaptureOpId ?? "";

type SelectionRead =
  | { kind: "none" }
  | { kind: "too_large" }
  | { kind: "ok"; quote: SelectionQuote };

function fail(
  reason: "pdf_large" | "pdf_failed" | "short" | "large",
  detail?: string,
  selection?: SelectionRead,
) {
  chrome.runtime
    .sendMessage({
      type: "extractionFailed",
      opId,
      url,
      reason,
      ...(detail ? { detail } : {}),
      ...(selection?.kind === "ok" ? { selection: selection.quote } : {}),
      ...(selection?.kind === "too_large" ? { selectionTooLarge: true } : {}),
    })
    .catch(() => {});
}

function readSelection(): SelectionRead {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed)
    return { kind: "none" };
  const text = selection.toString().replace(/\s+/g, " ").trim();
  if (!text) return { kind: "none" };
  if (new TextEncoder().encode(text).byteLength > MAX_HIGHLIGHT_BYTES)
    return { kind: "too_large" };
  const range = selection.getRangeAt(0);
  const root = document.body ?? document.documentElement;
  let prefix = "";
  let suffix = "";
  if (root) {
    try {
      const before = document.createRange();
      before.selectNodeContents(root);
      before.setEnd(range.startContainer, range.startOffset);
      prefix = before.toString().replace(/\s+/g, " ").trim().slice(-160);
    } catch {
      prefix = "";
    }
    try {
      const after = document.createRange();
      after.selectNodeContents(root);
      after.setStart(range.endContainer, range.endOffset);
      suffix = after.toString().replace(/\s+/g, " ").trim().slice(0, 160);
    } catch {
      suffix = "";
    }
  }
  return {
    kind: "ok",
    quote: {
      text,
      ...(prefix ? { prefix } : {}),
      ...(suffix ? { suffix } : {}),
    },
  };
}

function pdfFileName(href: string): string {
  try {
    const segment = new URL(href).pathname.split("/").pop() ?? "";
    const decoded = decodeURIComponent(segment).trim();
    if (!decoded) return "Document.pdf";
    return decoded.toLowerCase().endsWith(".pdf") ? decoded : `${decoded}.pdf`;
  } catch {
    return "Document.pdf";
  }
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function readBoundedBytes(
  response: Response,
  maxBytes: number,
): Promise<
  | { ok: true; bytes: Uint8Array<ArrayBuffer> }
  | { ok: false; reason: "large" | "failed" }
> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    return { ok: false, reason: "large" };
  }
  if (!response.body) {
    try {
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > maxBytes) return { ok: false, reason: "large" };
      return { ok: true, bytes };
    } catch {
      return { ok: false, reason: "failed" };
    }
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "large" };
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    return { ok: false, reason: "failed" };
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

async function uploadViaBackground(
  uploadUrl: string,
  bytes: Uint8Array,
): Promise<{ storageId?: string; error?: string }> {
  return new Promise((resolve) => {
    const port = chrome.runtime.connect({ name: "pdf-upload" });
    let settled = false;
    const finish = (value: { storageId?: string; error?: string }) => {
      if (settled) return;
      settled = true;
      try {
        port.disconnect();
      } catch {}
      resolve(value);
    };
    port.onMessage.addListener((reply: unknown) => {
      if (typeof reply === "object" && reply !== null) {
        const record = reply as { storageId?: unknown; error?: unknown };
        if (typeof record.storageId === "string") {
          finish({ storageId: record.storageId });
          return;
        }
        finish({
          error:
            typeof record.error === "string" ? record.error : "Upload failed.",
        });
        return;
      }
      finish({ error: "Upload failed." });
    });
    port.onDisconnect.addListener(() => {
      finish({ error: "Upload interrupted." });
    });
    port.postMessage({
      type: "start",
      opId,
      url,
      uploadUrl,
      totalBytes: bytes.byteLength,
    });
    for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_BYTES) {
      port.postMessage({
        type: "chunk",
        data: toBase64(bytes.subarray(offset, offset + CHUNK_BYTES)),
      });
    }
    port.postMessage({ type: "finish" });
  });
}

async function capturePdf() {
  let response: Response;
  try {
    response = await fetch(url, { credentials: "include" });
  } catch {
    fail("pdf_failed", "The browser couldn't read this PDF's bytes.");
    return;
  }
  if (!response.ok) {
    fail("pdf_failed", "The server refused access to this PDF.");
    return;
  }
  const read = await readBoundedBytes(response, MAX_PDF_BYTES);
  if (!read.ok) {
    if (read.reason === "large") {
      fail(
        "pdf_large",
        `This PDF is over ${MAX_PDF_BYTES / 1024 / 1024} MB, which is more than Marginalia can read.`,
      );
    } else {
      fail("pdf_failed", "The browser couldn't finish reading this PDF.");
    }
    return;
  }
  const bytes = read.bytes;
  if (bytes.byteLength === 0) {
    fail("pdf_failed", "This PDF file is empty.");
    return;
  }
  const head = new TextDecoder().decode(bytes.subarray(0, 1024));
  if (!head.includes("%PDF-")) {
    fail("pdf_failed", "This page didn't return a PDF file.");
    return;
  }
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const sha256 = Array.from(digest, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

  let grant: { ok?: boolean; uploadUrl?: string; message?: string } | null =
    null;
  try {
    grant = (await chrome.runtime.sendMessage({
      type: "pdfGrant",
      opId,
      url,
      sha256,
      size: bytes.byteLength,
    })) as { ok?: boolean; uploadUrl?: string; message?: string };
  } catch {
    grant = null;
  }
  if (!grant?.ok || !grant.uploadUrl) {
    fail("pdf_failed", grant?.message || "Couldn't start the PDF upload.");
    return;
  }

  let storageId: string | undefined;
  try {
    const uploaded = await fetch(grant.uploadUrl, {
      method: "POST",
      headers: { "Content-Type": "application/pdf" },
      body: new Blob([bytes], { type: "application/pdf" }),
    });
    if (uploaded.ok) {
      const payload = (await uploaded.json()) as { storageId?: unknown };
      if (typeof payload.storageId === "string") storageId = payload.storageId;
    }
  } catch {
    storageId = undefined;
  }

  if (!storageId && bytes.byteLength <= PORT_FALLBACK_MAX_BYTES) {
    const fallback = await uploadViaBackground(grant.uploadUrl, bytes);
    storageId = fallback.storageId;
    if (!storageId) {
      fail("pdf_failed", fallback.error || "Couldn't upload this PDF.");
      return;
    }
  }

  if (!storageId) {
    fail("pdf_failed", "Couldn't upload this PDF to Marginalia.");
    return;
  }

  chrome.runtime
    .sendMessage({
      type: "pdfUploaded",
      opId,
      url,
      fileName: pdfFileName(url),
      storageId,
    })
    .catch(() => {});
}

if (document.contentType === "application/pdf") {
  void capturePdf();
} else {
  const selection = readSelection();
  let article: ReturnType<Readability["parse"]> = null;
  try {
    const copy = document.cloneNode(true);
    if (copy instanceof Document)
      article = new Readability(copy, {
        maxElemsToParse: 50_000,
        charThreshold: 200,
      }).parse();
  } catch {
    article = null;
  }
  const text = article?.textContent?.trim() ?? "";
  if (article?.content && text.length >= 200) {
    if (new TextEncoder().encode(article.content).byteLength > 2_000_000) {
      fail("large", undefined, selection);
    } else {
      chrome.runtime
        .sendMessage({
          type: "extracted",
          opId,
          url,
          page: {
            title: (article.title || document.title).slice(0, 500),
            html: article.content,
            url,
            author: article.byline?.slice(0, 200) || undefined,
          },
          ...(selection.kind === "ok" ? { selection: selection.quote } : {}),
          ...(selection.kind === "too_large"
            ? { selectionTooLarge: true }
            : {}),
        })
        .catch(() => {});
    }
  } else {
    fail("short", undefined, selection);
  }
}
