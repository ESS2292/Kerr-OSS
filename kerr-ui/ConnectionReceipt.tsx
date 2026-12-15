import { useSyncExternalStore } from "react";
import { connectionReceipts, watchConnectionReceipts, type ConnectionReceiptData } from "./api-keys";
import type { Billing } from "./org-client";

export function ConnectionReceipt({ receipt, billing }: { receipt: ConnectionReceiptData; billing?: Billing }) {
  const read = receipt.verification === "confirmed" ? "Provider access confirmed"
    : receipt.verification === "rejected" ? "Key rejected" : "Provider access unconfirmed";
  const models = receipt.models === null ? "Model list unavailable" : receipt.models === 0 ? "No models listed"
    : `${receipt.models} ${receipt.models === 1 ? "model" : "models"} listed`;
  const payer = receipt.access === "subscription" ? "Subscription" : receipt.access === "api"
    ? billing === "subscriptions-only" ? "Pay-per-token blocked" : "Pay per token" : "Billing unconfirmed";
  return <span className="quiet connection-receipt">{read} · {models} · {payer} · Checked {new Date(receipt.checkedAt).toLocaleString()}</span>;
}

export function ModelConnectionReceipt({ instanceId, billing }: { instanceId: string; billing?: Billing }) {
  const receipt = useSyncExternalStore(watchConnectionReceipts, connectionReceipts, connectionReceipts).find(r => r.instanceId === instanceId);
  return receipt ? <ConnectionReceipt receipt={receipt} billing={billing} /> : null;
}
