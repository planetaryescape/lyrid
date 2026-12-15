"use client";

import { Download } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ANSWER_PATH, ANSWER_SIZE } from "@/lib/answer-files";
import {
  checkStorage,
  initialStatus,
  type OfflineStatus,
  offlineStatus,
  onOfflineChange,
  prepareAnswers,
  removeAnswers,
  stopPreparing,
} from "@/lib/offline-answers";
import { ConfirmAction } from "./settings-confirm";
import { quietControl } from "./settings-controls";

function problem(why: string) {
  switch (why) {
    case "download":
      return "The download stopped. Check your connection and try again.";
    case "verification":
      return "The file didn’t match the original. Download it again.";
    case "storage":
      return "Check site storage and free up space, then try again.";
    case "unavailable":
      return "Reload this page and check that your browser allows graphics acceleration and site storage.";
    case "remove":
      return "Couldn’t remove the file. Close any other tabs running offline answers and try again.";
    case "timeout":
      return "That took too long. Close other demanding apps and try again.";
    default:
      return "The sample question didn’t work. Check your browser’s graphics settings and try again.";
  }
}

function statusText(status: OfflineStatus) {
  switch (status.kind) {
    case "checking":
      return "Checking this browser…";
    case "installing":
      return status.percent === 100
        ? "Trying a sample question on this device…"
        : `Downloading · ${status.percent}%`;
    case "missing":
      return "Ask about a saved passage when you’re offline.";
    case "partial":
      return `Download paused · ${Math.floor((status.bytes * 100) / ANSWER_SIZE)}%`;
    case "ready":
      return "Ready offline. Online answers still come first.";
    case "saved":
      return "Downloaded. Try a sample question before you go offline.";
    case "failed":
      return problem(status.why);
    case "removing":
      return "Removing the download…";
    case "unavailable":
      return "";
  }
}

export function OfflineAnswers() {
  const status = useSyncExternalStore(
    onOfflineChange,
    offlineStatus,
    initialStatus,
  );
  useEffect(() => {
    void checkStorage();
    window.addEventListener("focus", checkStorage);
    return () => window.removeEventListener("focus", checkStorage);
  }, []);
  if (status.kind === "unavailable") return null;
  return (
    <section
      aria-label="Offline answers"
      className="space-y-2 border-t border-[var(--reader-border)] pt-3 text-[12.5px] leading-relaxed text-[var(--reader-fg-soft)]"
    >
      <h2 className="font-medium text-[var(--reader-fg)]">Offline answers</h2>
      <p role={status.kind === "failed" ? "alert" : "status"}>
        {statusText(status)}
      </p>
      <AnswerDownload status={status} />
    </section>
  );
}

function AnswerDownload({ status }: { status: OfflineStatus }) {
  const [confirming, setConfirming] = useState(false);
  if (status.kind === "checking" || status.kind === "removing") return null;
  if (status.kind === "installing")
    return (
      <div className="flex items-center gap-3">
        <progress
          aria-label="Offline answers"
          className="h-1 min-w-0 flex-1 accent-[var(--reader-fg)]"
          max={100}
          value={status.percent}
        />
        <button type="button" className={quietControl} onClick={stopPreparing}>
          Stop
        </button>
      </div>
    );
  const bytes = savedBytes(status);
  const available = bytes === ANSWER_SIZE;
  return (
    <>
      {!available && (
        <p>
          Hugging Face supplies the download. It doesn’t receive your questions
          or passages. Keep this tab open while the files download.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {(!confirming || bytes === 0) && (
          <button
            type="button"
            className={quietControl}
            onClick={() => void prepareAnswers(available ? "check" : "install")}
          >
            {!available && <Download size={15} aria-hidden="true" />}
            {downloadLabel(bytes)}
          </button>
        )}
        {bytes > 0 && (
          <ConfirmAction
            label="Remove"
            ariaLabel="Remove offline answers"
            question="Remove the download? You’ll still have any answers you kept."
            confirmLabel="Remove"
            open={confirming}
            onOpenChange={setConfirming}
            onConfirm={() => void removeAnswers()}
          />
        )}
        <a
          className="text-[11.5px] underline underline-offset-2"
          href={`${ANSWER_PATH}/notices.txt`}
          target="_blank"
          rel="noreferrer"
        >
          Licences
        </a>
      </div>
    </>
  );
}

function savedBytes(status: OfflineStatus) {
  if ("bytes" in status) return status.bytes;
  return status.kind === "saved" || status.kind === "ready" ? ANSWER_SIZE : 0;
}

function downloadLabel(bytes: number) {
  if (bytes === ANSWER_SIZE) return "Check offline answers";
  return bytes > 0 && bytes < ANSWER_SIZE
    ? "Resume download"
    : "Download · 2.4 GB";
}
