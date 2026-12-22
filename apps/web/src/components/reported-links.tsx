"use client";
import { api } from "@lyrid/backend/convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { useState } from "react";
import { failureSentence } from "@/lib/failure-copy";
import { reportLabel } from "@/lib/report-reasons";
import { ConfirmAction } from "./settings-confirm";
import { quietControl, settingsRow, textControl } from "./settings-controls";
import { SettingsSection } from "./settings-section";

export function ReportedLinks() {
  const rows = useQuery(api.shares.reported, {});
  const decide = useMutation(api.shares.decide);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState("");

  const act = async (choice: FunctionArgs<typeof api.shares.decide>) => {
    setBusy(true);
    setError("");
    try {
      await decide(choice);
    } catch (reason) {
      setError(
        failureSentence(reason, "Couldn’t change this page. Try again."),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection
      title="Reported pages"
      description={
        rows?.length === 0
          ? "No one has reported a shared page."
          : "Pages that readers shared and other people reported. Taking a page down turns off every link to that article, and the reader can’t share it again."
      }
    >
      {error && (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {error}
        </p>
      )}
      {rows?.map((row) => (
        <div key={row.articleId} className={settingsRow}>
          <div className="min-w-0 text-sm">
            <p className="font-medium break-words">{row.title}</p>
            <p className="mt-1 text-[13px] text-[var(--reader-muted)]">
              Shared by {row.email || "a reader"}
              {row.takenDown && " · taken down"}
            </p>
            <ul className="mt-2 space-y-1 text-[13px] text-[var(--reader-fg-soft)]">
              {row.reports.map((report) => (
                <li key={report._id} className="break-words">
                  {reportLabel(report.reason)}
                  {report.detail && `: ${report.detail}`}
                </li>
              ))}
            </ul>
            {!row.takenDown &&
              row.tokens.map((token, index) => (
                <a
                  key={token}
                  href={`/shared/${token}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`${textControl} mr-4`}
                >
                  {row.tokens.length > 1 ? `Open link ${index + 1}` : "Open"}
                </a>
              ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {row.takenDown ? (
              <button
                type="button"
                className={quietControl}
                disabled={busy}
                aria-label={`Put back ${row.title}`}
                onClick={() =>
                  void act({ articleId: row.articleId, decision: "put_back" })
                }
              >
                Put back
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className={quietControl}
                  disabled={busy}
                  aria-label={`Dismiss the reports on ${row.title}`}
                  onClick={() =>
                    void act({ articleId: row.articleId, decision: "keep" })
                  }
                >
                  Dismiss reports
                </button>
                <ConfirmAction
                  label="Take down"
                  ariaLabel={`Take down ${row.title}`}
                  question="Take this page down? Its links stop at once."
                  confirmLabel="Take down"
                  busy={busy}
                  open={confirming === row.articleId}
                  onOpenChange={(open) =>
                    setConfirming(open ? row.articleId : null)
                  }
                  onConfirm={() =>
                    void act({
                      articleId: row.articleId,
                      decision: "take_down",
                    })
                  }
                />
              </>
            )}
          </div>
        </div>
      ))}
    </SettingsSection>
  );
}
