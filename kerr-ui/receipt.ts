export type ReceiptTests = "passed" | "failed" | "not-run";

export interface ReceiptInput {
  title: string;
  model: string | null;
  files: readonly string[];
  tests: ReceiptTests;
  approvals: number;
  cost: number | null;
  startedAt: number | null;
  endedAt: number | null;
  answer?: string;
}

export interface Receipt {
  title: string;
  model: string;
  files: string[];
  tests: "Passed" | "Failed" | "Not run";
  approvals: number;
  cost: string;
  duration: string;
  answer: string;
}

export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return `${minutes}m${rest ? ` ${rest}s` : ""}`;
}

export function buildReceipt(input: ReceiptInput): Receipt {
  const files = [...new Set(input.files.map((f) => f.trim()).filter(Boolean))];
  const elapsed = input.startedAt !== null && input.endedAt !== null
    ? Math.max(0, Math.round((input.endedAt - input.startedAt) / 1000))
    : null;
  return {
    title: input.title.trim() || "Untitled session",
    model: input.model?.trim() || "Not reported",
    files,
    tests: input.tests === "passed" ? "Passed" : input.tests === "failed" ? "Failed" : "Not run",
    approvals: Math.max(0, Math.round(input.approvals)),
    cost: input.cost === null || !Number.isFinite(input.cost) ? "Not reported" : `$${input.cost.toFixed(2)}`,
    duration: elapsed === null ? "Not reported" : formatDuration(elapsed),
    answer: input.answer?.trim() ?? "",
  };
}

export function receiptMarkdown(receipt: Receipt): string {
  return [
    `# ${receipt.title}`,
    "",
    `- Model: ${receipt.model}`,
    `- Tests: ${receipt.tests}`,
    `- Approvals: ${receipt.approvals}`,
    `- Cost: ${receipt.cost}`,
    `- Duration: ${receipt.duration}`,
    `- Files changed: ${receipt.files.length}`,
    ...(receipt.files.length ? ["", "## Files", ...receipt.files.map((f) => `- ${f}`)] : []),
    ...(receipt.answer ? ["", "## Final answer", receipt.answer] : []),
  ].join("\n");
}
