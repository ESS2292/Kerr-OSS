import { useState } from "react";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/cn";
import { OATHBREAKER_ENDPOINT } from "../../shared/oathbreaker-provider";
import { useAddServer } from "./GlmServer";
import { KEY_FIELD } from "./keys/KeyRow";

export const OATHBREAKER_SETUP_ID = "oathbreaker-setup";

export function OathbreakerServer({ onAdded }: { onAdded: (id: string) => void }) {
  const [key, setKey] = useState("");
  const { busy, error, add } = useAddServer();

  return <form data-oathbreaker-server="" className="flex flex-col gap-2 px-3 py-3" onSubmit={(event) => {
    event.preventDefault();
    if (busy || !key.trim()) return;
    void add({ displayName: OATHBREAKER_ENDPOINT.name, url: OATHBREAKER_ENDPOINT.url, key: key.trim() }, onAdded).then((added) => { if (added) setKey(""); });
  }}>
    <h2 className="text-[14px] font-semibold text-ink">{t("apiInstances.oathbreakerSetup")}</h2>
    <p className="text-[12px] leading-4 text-ink-tertiary">
      {t("apiInstances.oathbreakerHint")}{" "}
      <a href="https://oathbreaker.ai/sign-up" target="_blank" rel="noreferrer" className="underline hover:text-ink">{t("apiInstances.oathbreakerGetKey")}</a>
    </p>
    <label className="flex flex-col gap-1 text-[13px] text-ink-secondary">
      {t("apiInstances.key")}
      <input type="password" value={key} onChange={(event) => setKey(event.target.value)} autoComplete="off" disabled={busy}
        placeholder="ob_sk_…" className={cn(KEY_FIELD, "font-sans")} />
    </label>
    <button type="submit" disabled={busy || !key.trim()} className="ui-button self-end">{t(busy ? "apiInstances.adding" : "apiInstances.add")}</button>
    {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
  </form>;
}
