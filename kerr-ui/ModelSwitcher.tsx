// Model switcher with preview before cut: pick any model from any engine, see what the switch means (same session or
// a new engine, context fit, warm or cold, how it is paid for), then confirm. Nothing changes until Switch.
import { auditionFor, auditionLabel } from "./audition";
import { opsState } from "./ops-driver";
import { loadHiddenModels, modelKey } from "./CodeSettings";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { cachedSignInProviders, latestTodos, loadModels, rowsOf, switchModel, type Session } from "./client";
import { loadSettings } from "./org-client";
import { COST_LABEL, previewSwitch, tokens, type Billing, type CatalogModel } from "./switch-preview";
import { outOfQuota, quotaNote, useEngineLimits } from "./quota";
import { undoable } from "./Toasts";
import { rememberProject } from "./ux-more";
import { handoffChecklist, handoffNote } from "./ops";
import { setHandoff } from "./ops-driver";
import { beginMemoryHandoff } from "./ai-memory-client";
import { signatureColor } from "./model-signature";
import { prettyModel } from "./boot-widgets";
import { sortProviderModels } from "@/lib/model-priority";
import { favoriteKey, toggleFavoriteModel, useFavoriteModels } from "@/lib/favorite-models";
import { favoriteModelsFor, loadModelPresets, saveModelPreset, type ModelPresets } from "@/lib/model-presets";
import { CouncilPicker } from "./CouncilPicker";
import { councilPresetsFor, type CouncilPreset } from "./council-model";
import { readCouncil, writeCouncil } from "./council-session";
import { hiddenWhileSignedOut, orderSections, SECTION_BADGE_LABEL, SECTION_CATEGORY_LABEL, sectionKind, visibleRows } from "./model-sections";
import { openApiKeyDialog } from "./api-keys";
import { OPEN_SETTINGS_EVENT } from "./StarterTeams";
import { ModelConnectionReceipt } from "./ConnectionReceipt";

const KIND_LABEL = { same: "Current model", model: "Same session, new model", engine: "New engine" } as const;

export function ModelSwitcher({ session, openSignal = 0 }: { session: Session; openSignal?: number }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (openSignal) setOpen(true); }, [openSignal]);
  const [models, setModels] = useState<CatalogModel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [picked, setPicked] = useState<CatalogModel | null>(null);
  const [pickedEffort, setPickedEffort] = useState("");
  const [presets, setPresets] = useState<ModelPresets>(() => loadModelPresets());
  const [councilId, setCouncilId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [billing, setBilling] = useState<Billing>("subscriptions-only");
  const search = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [placement, setPlacement] = useState<CSSProperties>();
  // Engines out of quota stay listed, greyed, with when they come back. Local models never run out.
  const limits = useEngineLimits(open);
  const outOf = (m: CatalogModel) => (m.local ? null : outOfQuota(limits, m.instanceId));
  const root = useRef<HTMLDivElement>(null);
  const starred = useFavoriteModels();

  useLayoutEffect(() => {
    if (!open || !panel.current) return;
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const sheet = panel.current;
    const position = () => {
      const anchor = root.current?.getBoundingClientRect();
      if (!anchor) return;
      const width = window.innerWidth;
      const height = window.innerHeight;
      const margin = 12;
      const sheetWidth = Math.min(760, width - margin * 2);
      const maxHeight = height - margin * 2;
      const sheetHeight = Math.min(sheet.offsetHeight, maxHeight);
      const below = anchor.bottom + 8;
      const above = anchor.top - sheetHeight - 8;
      const top = below + sheetHeight <= height - margin ? below : Math.max(margin, above);
      const left = Math.max(margin, Math.min(anchor.right - sheetWidth, width - margin - sheetWidth));
      setPlacement(previous => previous?.top === top && previous.left === left && previous.width === sheetWidth && previous.maxHeight === maxHeight
        ? previous : { top, left, right: "auto", bottom: "auto", width: sheetWidth, maxHeight });
    };
    const observer = new ResizeObserver(position);
    observer.observe(sheet);
    if (root.current) observer.observe(root.current);
    position();
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    setPicked(null);
    setPickedEffort("");
    setPresets(loadModelPresets());
    setCouncilId(readCouncil(session.threadId)?.id ?? null);
    setQuery("");
    setError(null);
    // Only available, signed-in (or local) engines and non-hidden models show up (the session's current model always stays visible).
    Promise.all([loadModels(), loadHiddenModels().catch(() => [] as string[])]).then(([all, hidden]) => setModels(all.filter((m) => {
      const isCurrent = m.instanceId === session.model?.instanceId && m.model === session.model?.model;
      return isCurrent || (!hidden.includes(modelKey(m)) && (m.available || (!m.signedIn && !m.local)));
    })), (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    loadSettings().then((s) => setBilling(s.billing), () => undefined);
    search.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      returnFocus.current?.focus();
    };
    const onClick = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!root.current?.contains(target) && !panel.current?.contains(target)) setOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onClick);
    return () => { window.removeEventListener("keydown", onKey, true); window.removeEventListener("mousedown", onClick); };
  }, [open, session.threadId]);

  const current = models?.find((m) => m.instanceId === session.model?.instanceId && m.model === session.model?.model);
  const activeCouncil = readCouncil(session.threadId);
  // A raw model id ("claude-opus-5-5") reads as its name ("Claude Opus 5.5"); a label with spaces is already a name.
  const rawLabel = current?.label ?? session.model?.model;
  const currentLabel = activeCouncil?.name ?? (rawLabel ? prettyModel(rawLabel) : "Pick a model");

  const groups = useMemo(() => {
    const needle = query.trim().toLowerCase();
    // A local model is offered by every engine that can drive it. List it once: on the session's own engine when that
    // engine offers it (the conversation carries over), else on OpenCode, Kerr's coding engine, else the first.
    const rank = (m: CatalogModel) => (m.instanceId === session.model?.instanceId ? 0 : m.instanceId === "opencodeGo" ? 1 : 2);
    const seenLocal = new Map<string, CatalogModel>();
    for (const m of models ?? []) {
      if (!m.local) continue;
      const kept = seenLocal.get(m.model);
      if (!kept || rank(m) < rank(kept)) seenLocal.set(m.model, m);
    }
    const unique = (models ?? []).filter((m) => (!m.local || seenLocal.get(m.model) === m) && !hiddenWhileSignedOut(m, session.model ?? undefined));
    const shown = unique.filter((m) => {
      if (!needle) return true;
      const kind = sectionKind(m);
      return `${m.label} ${m.engine} ${m.model} ${SECTION_BADGE_LABEL[kind]} ${SECTION_CATEGORY_LABEL[kind]}`.toLowerCase().includes(needle);
    });
    const byEngine = new Map<string, CatalogModel[]>();
    // Local models first: they need no account and cost nothing.
    for (const m of [...shown].sort((a, b) => Number(b.local) - Number(a.local))) {
      const key = m.local ? "On this computer" : m.engine;
      byEngine.set(key, [...(byEngine.get(key) ?? []), m]);
    }
    return [...byEngine.entries()].map(([key, list]): [string, CatalogModel[]] => {
      if (key === "On this computer" || list.length < 2) return [key, list];
      const sample = list[0]!;
      const ranked = sortProviderModels(
        { instanceId: sample.instanceId, access: sample.access, driverKind: sample.driverKind, serverKind: sample.serverKind },
        list.map((m) => ({ id: m.model, label: m.label, raw: m })),
      );
      return [key, ranked.map((entry) => entry.raw)];
    });
  }, [models, query, session.model?.instanceId]);

  const favoriteRows = useMemo(() => favoriteModelsFor(groups.flatMap(([, list]) => list), starred), [groups, starred]);
  const visibleGroups = useMemo(() => orderSections(groups
    .map(([group, list]) => [group, list.filter((m) => !starred.has(favoriteKey(m.instanceId, m.model)))] as const)
    .filter(([, list]) => list.length > 0)), [groups, starred]);
  const searching = query.trim().length > 0;
  const needle = query.trim().toLowerCase();
  const signInNeeded = models ? cachedSignInProviders().filter(provider => !needle || `${provider.engine} ${provider.instanceId}`.toLowerCase().includes(needle)
    || models.some(model => model.instanceId === provider.instanceId && `${model.model} ${model.label}`.toLowerCase().includes(needle))) : [];
  const toggleSection = (key: string) => setExpanded((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });

  const basePreview = picked ? previewSwitch(session.model, picked, session.contextTokens, billing) : null;
  const pickedOut = picked ? outOf(picked) : null;
  const preview = basePreview && pickedOut && basePreview.kind !== "same"
    ? { ...basePreview, blocked: [...basePreview.blocked, `${picked!.engine}: ${quotaNote(pickedOut)}. Pick another model, or switch after it resets.`] }
    : basePreview;
  const councils = useMemo(() => {
    const available = (models ?? []).filter(m => m.available && (m.signedIn || m.local)).map((model) => ({ instanceId: model.instanceId, model: model.model }));
    const live = councilPresetsFor(available);
    return live.length ? live : [];
  }, [models]);
  const council: CouncilPreset | null = councils.find((preset) => preset.id === councilId)
    ?? (activeCouncil && activeCouncil.id === councilId ? activeCouncil : null);

  const useCouncil = (preset: CouncilPreset) => {
    writeCouncil(session.threadId, preset);
    setOpen(false);
    setPicked(null);
  };

  const clearCouncil = () => {
    writeCouncil(session.threadId, null);
    setCouncilId(null);
  };

  const modelRow = (m: CatalogModel) => {
    const isCurrent = m === current;
    const out = outOf(m);
    const favorite = starred.has(favoriteKey(m.instanceId, m.model));
    const preset = presets[favoriteKey(m.instanceId, m.model)];
    return (
      <div className="switcher-row-wrap" key={`${m.instanceId} ${m.model}`}>
        <button
          type="button"
          className={`switcher-row${picked === m ? " picked" : ""}${out ? " out" : ""}`}
          title={out ? quotaNote(out) : undefined}
          onClick={() => {
            setPicked(m);
            setPickedEffort(preset?.effort ?? "");
          }}
        >
          <span className="name"><i className="switcher-sig" style={{ background: signatureColor(`${m.engine} ${m.label} ${m.model}`, 64) }} aria-hidden />{m.label}</span>
          <span className="tags">
            {isCurrent && <em className="cur">current</em>}
            {m.local && <em className={`access local${m.loaded ? " ok" : ""}`}>{m.loaded ? "Local · warm" : "Local"}</em>}
            {m.local && <em>via {m.engine}</em>}
            {!m.local && m.access === "subscription" && <em className="access subscription" title="Included in a subscription">Subscription</em>}
            {!m.local && m.access === "api" && <em className="access pay-per-use" title="Pay-per-token API key">API key</em>}
            {!m.local && m.access !== "subscription" && m.access !== "api" && <em className="access local" title="Custom endpoint">{m.engine}</em>}
            {m.contextWindow ? <em>{tokens(m.contextWindow)}</em> : null}
            {preset?.effort && <em>{preset.effort}</em>}
            {!m.local && !m.signedIn && <em className="warn">sign in</em>}
            {out && <em className="warn">{quotaNote(out).replace("Out of quota", "out")}</em>}
          </span>
        </button>
        <button
          type="button"
          className={`switcher-favorite${favorite ? " on" : ""}`}
          aria-pressed={favorite}
          aria-label={`${favorite ? "Remove" : "Add"} ${m.label} ${favorite ? "from" : "to"} favorites`}
          title={favorite ? "Remove from favorites" : "Add to favorites"}
          onClick={() => toggleFavoriteModel(m.instanceId, m.model)}
        >
          {favorite ? "★" : "☆"}
        </button>
      </div>
    );
  };

  const confirm = async () => {
    if (!picked || !preview || preview.blocked.length || preview.kind === "same") return;
    setBusy(true);
    try {
      const before = session.model;
      const selection = { instanceId: picked.instanceId, model: picked.model, ...(pickedEffort ? { effort: pickedEffort } : {}) };
      if (picked.effortLevels?.length) {
        setPresets(saveModelPreset(picked.instanceId, picked.model, pickedEffort ? { effort: pickedEffort } : null));
      }
      await switchModel(session.profileId, session.threadId, selection);
      writeCouncil(session.threadId, null);
      setOpen(false);
      // The project remembers it: new sessions in this project start on the same model.
      rememberProject(session.cwd, { model: { instanceId: picked.instanceId, model: picked.model } });
      // A new engine starts without the old one's memory of this session: hand it a written summary
      // and record a durable structured handoff in local ai-memory (fail-open if offline).
      if (preview.kind === "engine") {
        const rows = rowsOf(session.threadId) ?? [];
        const todos = latestTodos(rows);
        const files = [...new Set(rows.flatMap((r) => (r.kind === "tool" && r.tool.ok !== false && /^(edit|write|multiedit|patch|apply|create)/i.test(r.tool.title.trim()) && r.tool.summary ? [r.tool.summary] : [])))];
        const note = handoffNote(rows, todos, files);
        setHandoff(session.threadId, note);
        void beginMemoryHandoff({
          summary: note,
          nextSteps: (todos ?? []).filter((t) => t.status !== "completed").map((t) => t.content),
          filesTouched: files,
          cwd: session.cwd,
        });
      }
      if (before) undoable(`Switched to ${picked.label}`, { undo: () => switchModel(session.profileId, session.threadId, before) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="switcher" ref={root}>
      <button className="switcher-current" onClick={() => setOpen((v) => !v)} aria-expanded={open} title="Switch model">
        <span className="switcher-dot" aria-hidden />
        {currentLabel}
        <span className="switcher-caret" aria-hidden>▾</span>
      </button>
      {open && createPortal(
        <div ref={panel} className="switcher-panel viewport-switcher" style={placement} role="dialog" aria-label="Switch model">
          <div className="switcher-list">
            <input ref={search} className="switcher-search" placeholder="Search models" aria-label="Search models" value={query} onChange={(e) => setQuery(e.target.value)} />
            <section className="council-section">
              <h5>Kerr councils</h5>
              {councils.length ? (
                <CouncilPicker presets={councils} selectedId={councilId} onSelect={(id) => { setCouncilId(id); setPicked(null); }} />
              ) : (
                <p className="quiet">Add a second signed-in model to use a council.</p>
              )}
            </section>
            {error && <p className="quiet">{error}</p>}
            {!models && !error && <p className="quiet">Reading models</p>}
            {favoriteRows.length > 0 && (
              <section>
                <h5>Favorites</h5>
                {favoriteRows.map(modelRow)}
              </section>
            )}
            {visibleGroups.map((section, i) => {
              const open = expanded.has(section.key);
              const rows = visibleRows(section.models, { expanded: open, searching, current });
              const hidden = section.models.length - rows.length;
              const startsCategory = visibleGroups[i - 1]?.kind !== section.kind;
              return (
                <section key={section.key} className={`switcher-section ${section.kind}`}>
                  {startsCategory && <p className={`switcher-divider ${section.kind}`}>{SECTION_CATEGORY_LABEL[section.kind]}</p>}
                  <h5>
                    {section.title}
                    {section.kind === "api" && <em className="access pay-per-use" title="Pay-per-token API key">API key</em>}
                    {section.kind === "subscription" && <em className="access subscription" title="Included in a subscription">Subscription</em>}
                    {section.kind === "local" && <em className="access local" title="Free local model on this PC">Local</em>}
                    <span className="switcher-count">{section.models.length}</span>
                  </h5>
                  {rows.map(modelRow)}
                  {!searching && hidden > 0 && (
                    <button type="button" className="switcher-more" aria-expanded={false} onClick={() => toggleSection(section.key)}>Show {hidden} more</button>
                  )}
                  {!searching && open && section.models.length > 5 && (
                    <button type="button" className="switcher-more" aria-expanded onClick={() => toggleSection(section.key)}>Show less</button>
                  )}
                </section>
              );
            })}
            {signInNeeded.length > 0 && <details className="switcher-sign-in" open={searching || undefined}>
              <summary>Needs sign-in</summary>
              {signInNeeded.map(model => <div key={model.instanceId} className="switcher-sign-in-row">
                <span>{model.engine}</span>
                <button type="button" className="link" onClick={() => { setOpen(false); window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: "ai" })); }}>Open AI settings</button>
              </div>)}
            </details>}
            <button type="button" className="switcher-add-key" onClick={() => { setOpen(false); openApiKeyDialog(returnFocus.current); }}>+ Add an API key</button>
          </div>
          <aside className="switcher-preview">
            {council ? (
              <>
                <p className="eyebrow">Council model</p>
                <h4 className="switcher-prev-title">{council.name}</h4>
                <p className="quiet">{council.references.length + 1} models · one answer</p>
                <dl>
                  <dt>References</dt>
                  <dd>{council.references.map((model) => model.model).join(", ")}</dd>
                  <dt>Aggregator</dt>
                  <dd>{council.aggregator.model}</dd>
                  <dt>Tools</dt>
                  <dd>Not used during the fan-out</dd>
                </dl>
                <p className="switcher-note">References answer first. The aggregator writes the only reply in this session.</p>
                <button className="switcher-go" onClick={() => useCouncil(council)}>Use council</button>
                {activeCouncil && <button className="ghost small" onClick={clearCouncil}>Use a normal model</button>}
              </>
            ) : !picked || !preview ? (
              <p className="quiet">Pick a model to see what switching means before anything changes.</p>
            ) : (
              <>
                <p className="eyebrow">{KIND_LABEL[preview.kind]}</p>
                <h4 className="switcher-prev-title"><i className="switcher-sig" style={{ background: signatureColor(`${picked.engine} ${picked.label} ${picked.model}`, 64) }} aria-hidden />{picked.label}</h4>
                <p className="quiet switcher-prev-engine">
                  <span>{picked.engine}</span>
                  {picked.local
                    ? <em className="access local">Local</em>
                    : picked.access === "subscription"
                      ? <em className="access subscription">Subscription</em>
                      : picked.access === "api"
                        ? <em className="access pay-per-use">API key</em>
                        : null}
                </p>
                <ModelConnectionReceipt instanceId={picked.instanceId} billing={billing} />
                <dl>
                  <dt>Context</dt>
                  <dd>
                    {preview.fit ? (
                      <>
                        <span className={`fitbar${preview.fit.ratio > 1 ? " over" : preview.fit.ratio > 0.9 ? " near" : ""}`}><i style={{ width: `${Math.min(100, preview.fit.ratio * 100)}%` }} /></span>
                        <span>{tokens(preview.fit.used)} / {tokens(preview.fit.limit)} · <b className={preview.fit.ratio > 1 ? "fit-over" : preview.fit.ratio > 0.85 ? "fit-near" : "fit-ok"}>{preview.fit.ratio > 1 ? "Exceeds" : preview.fit.ratio > 0.85 ? "Tight" : "Optimal"}</b></span>
                      </>
                    ) : picked.contextWindow ? `${tokens(picked.contextWindow)} window` : "Not reported"}
                  </dd>
                  <dt>Ready</dt>
                  <dd>{preview.warm === "loaded" ? "Loaded, answers right away" : preview.warm === "cold" ? "Loads on first reply" : "Cloud"}</dd>
                  <dt>Cost</dt>
                  <dd>{COST_LABEL[preview.cost]}</dd>
                  <dt>Your tasks</dt>
                  <dd title="Measured by Kerr Bench on your own tasks, for this model as it is now. Capability labels alone never count as a pass.">{auditionLabel(auditionFor(opsState().bench, { instanceId: picked.instanceId, model: picked.model, contextWindow: picked.contextWindow ?? null }))}</dd>
                  {picked.effortLevels && picked.effortLevels.length > 0 && (
                    <>
                      <dt>Effort</dt>
                      <dd>
                        <select
                          aria-label="Reasoning effort"
                          value={pickedEffort}
                          onChange={(event) => setPickedEffort(event.target.value)}
                        >
                          <option value="">Model default</option>
                          {picked.effortLevels.map((level) => <option key={level} value={level}>{level[0]!.toUpperCase() + level.slice(1)}</option>)}
                        </select>
                      </dd>
                    </>
                  )}
                  <dt>{preview.kind === "engine" ? "Handoff" : "Keeps"}</dt>
                  <dd>
                    <ul className="switcher-checklist" aria-label={preview.kind === "engine" ? "Handoff includes" : "Switch keeps"}>
                      {handoffChecklist(preview.kind).map((item) => <li key={item}>{item}</li>)}
                    </ul>
                  </dd>
                </dl>
                {preview.blocked.map((line) => <p key={line} className="switcher-block">{line}</p>)}
                {preview.notes.map((line) => <p key={line} className="switcher-note">{line}</p>)}
                <button className="switcher-go" disabled={busy || preview.kind === "same" || preview.blocked.length > 0} onClick={() => void confirm()}>
                  {preview.kind === "same" ? "Already on this model" : busy ? (preview.kind === "engine" ? "Handing off" : "Switching") : preview.kind === "engine" ? "Hand off" : "Switch"}
                </button>
              </>
            )}
          </aside>
        </div>, document.body,
      )}
    </div>
  );
}
