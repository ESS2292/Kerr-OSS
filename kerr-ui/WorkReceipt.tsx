import { useMemo, useState } from "react";
import type { Profile, Row, Session } from "./client";
import { buildReceipt, receiptMarkdown, type ReceiptTests } from "./receipt";
import { toast } from "./Toasts";

export function WorkReceipt({
  session,
  profile,
  rows,
  files,
  tests,
  cost,
  onOpenDiff,
}: {
  session: Session;
  profile?: Profile;
  rows: readonly Row[];
  files: readonly string[];
  tests: ReceiptTests;
  cost: number | null;
  onOpenDiff?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const receipt = useMemo(() => {
    const approvals = rows.filter((row) => row.kind === "ask" && Boolean(row.resolved)).length;
    const answer = [...rows].reverse().find((row): row is Extract<Row, { text: string }> => row.kind === "agent");
    return buildReceipt({
      title: session.title || "Untitled session",
      model: session.model?.model ?? profile?.model ?? null,
      files,
      tests,
      approvals,
      cost,
      startedAt: rows[0]?.at ?? null,
      endedAt: rows.at(-1)?.at ?? null,
      answer: answer?.text ?? "",
    });
  }, [session, profile, rows, files, tests, cost]);

  const share = async () => {
    try {
      await navigator.clipboard.writeText(receiptMarkdown(receipt));
      setCopied(true);
      toast("Receipt copied");
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast("Could not copy the receipt", { tone: "error" });
    }
  };

  return (
    <section className="work-receipt" aria-label="Proof of work">
      <header>
        <div>
          <strong>Proof of work</strong>
          <span className="quiet"> · {receipt.tests === "Passed" ? "verified" : receipt.tests === "Failed" ? "checks failed" : "tests not run"}</span>
        </div>
        <div className="work-receipt-actions">
          {onOpenDiff && files.length > 0 && <button type="button" className="ghost small" onClick={onOpenDiff}>Open diff</button>}
          <button type="button" className="ghost small" onClick={() => void share()}>{copied ? "Copied" : "Share receipt"}</button>
        </div>
      </header>
      <dl className="work-receipt-grid">
        <div><dt>Model</dt><dd>{receipt.model}</dd></div>
        <div><dt>Tests</dt><dd>{receipt.tests}</dd></div>
        <div><dt>Files</dt><dd>{receipt.files.length}</dd></div>
        <div><dt>Approvals</dt><dd>{receipt.approvals}</dd></div>
        <div><dt>Cost</dt><dd>{receipt.cost}</dd></div>
        <div><dt>Time</dt><dd>{receipt.duration}</dd></div>
      </dl>
      {receipt.files.length > 0 && (
        <ul className="work-receipt-files">
          {receipt.files.map((file) => <li key={file} className="mono">{file}</li>)}
        </ul>
      )}
    </section>
  );
}
