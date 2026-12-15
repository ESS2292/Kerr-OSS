import { useEffect, useState } from "react";
import { loadModels } from "./client";
import { BILLING_CHANGED, loadSettings, type Billing } from "./org-client";
import { catalogPayer } from "./run-estimate";
import type { ChatPayer } from "./chats-client";
import type { CatalogModel } from "./switch-preview";

/** The billing policy and model catalog a preview needs to name who pays, kept current when Settings changes. */
export function useBilling(): { billing: Billing | undefined; payerOf: (instanceId: string, model: string) => ChatPayer } {
  const [catalog, setCatalog] = useState<readonly CatalogModel[]>([]);
  const [billing, setBilling] = useState<Billing>();
  useEffect(() => {
    let live = true;
    const read = () => { loadSettings().then((s) => { if (live) setBilling(s.billing); }, () => undefined); };
    loadModels().then((list) => { if (live) setCatalog(list); }, () => undefined);
    read();
    window.addEventListener(BILLING_CHANGED, read);
    return () => { live = false; window.removeEventListener(BILLING_CHANGED, read); };
  }, []);
  return { billing, payerOf: (instanceId, model) => catalogPayer(catalog, { instanceId, model }) };
}
