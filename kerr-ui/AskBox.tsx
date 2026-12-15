// "Just ask", on the Brain: type what you want and Kerr routes it with role-card matching, live plan-rate
// quota awareness, pinned-node multi-targeting, live ai-memory wiki recall, and 1-prompt Mission Split.
import { useEffect, useMemo, useRef, useState } from "react";
import { useKerrDictation } from "./dictation";
import { queryMemory, readMemoryPage, type MemoryQueryHit } from "./ai-memory-client";
import {
  proposeMissionSplit,
  missionRecipients,
  smartRouteAsk,
  type MissionTrack,
  type PlanRateEntry,
} from "./brain-smart";
import { cachedModels, warmAskAhead, type Profile } from "./client";
import { useAgentSpeeds } from "./agent-speeds";
import { catalogPayer, PAYER_LABEL } from "./run-estimate";
import { loadRoomRehearsal, MODE_LABEL, type RoomRehearsal } from "./chats-client";
import type { OrgState } from "./org-view";
import { folderName, type Route } from "./ux";
import { contextPayload, contextSection, saveCapture, type Capture, type ContextSource } from "./operating-brief";
import * as Icon from "./Icons";
import { displayName } from "@/lib/display-name";
import {
  fetchAgentOutcomes,
  requestServerRoute,
  routeByComplexity,
  selectEffectiveAutoRoute,
  sendWithFailover,
  type AgentOutcomesByBot,
  type ComplexityRouteResult,
} from "./complexity-router";
import { useBilling } from "./use-billing";
import { readAskDraft, saveAskDraft } from "./jobs-client";
import { toast } from "./Toasts";

export interface FailedSendNotice {
  target: string;
  error: string;
  prompt: string;
  at: number;
}

const SPEC_MODE_PREFIX = "[SPEC MODE — Plan only, do NOT edit files yet. Output: 1) Files to change, 2) Exact steps, 3) Verification command. Wait for approval before making edits.]\n\n";

export type AskTarget = Route;

export function AskBox({
  profiles,
  chief,
  lastCode,
  onSend,
  onSendPinned,
  onLaunchMission,
  org,
  planRates,
  pinnedIds = [],
  onUnpin,
  onClearPins,
  memoryOnline = false,
  contextChoices = [],
  incomingDraft,
  onSendFailed,
  placeholder = "Ask Kerr anything. It sends it to the right place.",
}: {
  profiles: Profile[];
  chief: string | null;
  lastCode: { cwd: string | null; profileId: string | null };
  placeholder?: string;
  org?: OrgState | null;
  planRates?: readonly PlanRateEntry[] | null;
  pinnedIds?: readonly string[];
  onUnpin?: (profileId: string) => void;
  onClearPins?: () => void;
  memoryOnline?: boolean;
  contextChoices?: readonly ContextSource[];
  incomingDraft?: { id: number; text: string } | null;
  onSendFailed?: (failure: FailedSendNotice | null) => void;
  onSend: (text: string, route: Route) => Promise<void>;
  onSendPinned?: (text: string, profileIds: string[]) => Promise<void>;
  onLaunchMission?: (tracks: MissionTrack[]) => Promise<void>;
}) {
  const [text, setTextState] = useState(() => readAskDraft("brain"));
  const setText = (next: string | ((prev: string) => string)) => {
    setTextState((prev) => {
      const resolved = typeof next === "function" ? next(prev) : next;
      saveAskDraft("brain", resolved);
      return resolved;
    });
  };
  const [override, setOverride] = useState<Route | null>(null);
  const [busy, setBusy] = useState(false);
  const [rehearsing, setRehearsing] = useState(false);
  const [specMode, setSpecMode] = useState<boolean>(() => {
    try { return localStorage.getItem("kerr.specMode") === "on"; } catch { return false; }
  });
  const toggleSpecMode = () => {
    setSpecMode((prev) => {
      const next = !prev;
      try { localStorage.setItem("kerr.specMode", next ? "on" : "off"); } catch {}
      return next;
    });
  };
  const [autoRoute, setAutoRoute] = useState<boolean>(() => {
    try { return localStorage.getItem("kerr.autoRoute") === "on"; } catch { return false; }
  });
  const toggleAutoRoute = () => {
    setAutoRoute((prev) => {
      const next = !prev;
      try { localStorage.setItem("kerr.autoRoute", next ? "on" : "off"); } catch {}
      return next;
    });
  };
  const [error, setError] = useState<string | null>(null);
  const [contextId, setContextId] = useState<string | null>(null);
  const attachedContext = contextChoices.find(source => source.id === contextId && source.health !== "unavailable") ?? null;
  const omittedContexts = contextChoices.filter(source => source.health === "unavailable");
  const [showOmittedContext, setShowOmittedContext] = useState(false);
  const [showContext, setShowContext] = useState(false);
  const [capture, setCapture] = useState<{ kind: Capture["kind"]; text: string } | null>(null);
  const incomingSeen = useRef<number | null>(null);
  const askInput = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!incomingDraft || incomingSeen.current === incomingDraft.id) return;
    incomingSeen.current = incomingDraft.id;
    setText(value => value.trim() ? `${value}\n\n${incomingDraft.text}` : incomingDraft.text);
    askInput.current?.focus();
  }, [incomingDraft]);
  const [handsFree, setHandsFree] = useState<boolean>(() => {
    try { return localStorage.getItem("kerr.voiceHandsFree") === "on"; } catch { return false; }
  });
  const dictation = useKerrDictation({ draftId: "kerr-brain-ask", text, onText: setText });
  const { speechError, dismissSpeechError } = dictation;
  useEffect(() => {
    if (!speechError) return;
    setError(typeof speechError === "string" ? speechError : "Voice input is unavailable right now.");
    dismissSpeechError();
  }, [speechError, dismissSpeechError]);
  const wasRecording = useRef(false);
  const sendNowRef = useRef<() => void>(() => undefined);

  // Live debounced ai-memory wiki recall (strictly fail-open when offline)
  const [hits, setHits] = useState<MemoryQueryHit[]>([]);
  const [attachedPaths, setAttachedPaths] = useState<string[]>([]);
  const querySeq = useRef(0);

  useEffect(() => {
    const q = text.trim();
    const seq = ++querySeq.current;
    if (rehearsing || !memoryOnline || q.length < 4) {
      setHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void queryMemory(q)
        .then((res) => {
          if (seq !== querySeq.current) return;
          setHits(res.ok ? res.hits.slice(0, 3) : []);
        })
        .catch(() => {
          if (seq === querySeq.current) setHits([]);
        });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [text, memoryOnline, rehearsing]);

  // 1-Prompt Mission Split inline sheet state
  const [missionTracks, setMissionTracks] = useState<MissionTrack[] | null>(null);

  const speeds = useAgentSpeeds();
  const { billing } = useBilling();
  const [outcomes, setOutcomes] = useState<AgentOutcomesByBot>({});
  const [serverRoute, setServerRoute] = useState<ComplexityRouteResult | null>(null);

  useEffect(() => {
    if (rehearsing) return;
    let alive = true;
    void fetchAgentOutcomes().then((data) => { if (alive) setOutcomes(data); });
    return () => { alive = false; };
  }, [rehearsing]);

  useEffect(() => {
    const q = text.trim();
    if (rehearsing || q.length < 3 || /^\s*@/.test(q) || profiles.length === 0) {
      setServerRoute(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void requestServerRoute({
        text: q,
        profiles,
        speeds,
        planRates,
        signal: controller.signal,
      }).then((res) => {
        if (controller.signal.aborted || !res) return;
        setOutcomes(res.outcomes);
        setServerRoute(res.route);
      });
    }, 220);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [text, profiles, speeds, planRates, rehearsing]);

  const suggestedRoute = useMemo(() => {
    if (!text.trim() || /^\s*@/.test(text) || profiles.length === 0) return null;
    return serverRoute ?? routeByComplexity({ text, profiles, speeds, outcomes, planRates, billing });
  }, [text, profiles, speeds, outcomes, planRates, billing, serverRoute]);

  const complexityRoute = useMemo(() => {
    if (override || pinnedIds.length > 0) return null;
    return selectEffectiveAutoRoute(autoRoute, suggestedRoute);
  }, [autoRoute, override, pinnedIds.length, suggestedRoute]);
  const smart = useMemo(
    () =>
      text.trim() || pinnedIds.length > 0
        ? smartRouteAsk({ text, profiles, chief, lastCode, org, planRates, pinnedIds, speeds })
        : null,
    [text, profiles, chief, lastCode, org, planRates, pinnedIds, speeds],
  );
  const autoRouteTarget: Route | null = complexityRoute
    ? { to: "agent", profileId: complexityRoute.chosen.id, why: complexityRoute.reason }
    : null;

  const route = override ?? autoRouteTarget ?? smart?.route ?? null;
  const trimmedAsk = text.trim();
  const explicitWarm = Boolean(override?.to === "agent" || (route?.to === "agent" && /^@\S+/.test(trimmedAsk)));
  const warmFor = route?.to === "agent" && !rehearsing && (explicitWarm || trimmedAsk.length >= 1) ? route.profileId : null;
  useEffect(() => {
    if (!warmFor) return;
    if (explicitWarm) { warmAskAhead(warmFor); return; }
    const timer = window.setTimeout(() => warmAskAhead(warmFor), 100);
    return () => window.clearTimeout(timer);
  }, [warmFor, explicitWarm]);
  const showRoomPlan = rehearsing && route?.to === "chats";
  const [roomPlan, setRoomPlan] = useState<RoomRehearsal | null>(null);
  const [roomError, setRoomError] = useState("");
  const [roomRefresh, refreshRoom] = useState(0);
  useEffect(() => {
    setRoomPlan(null);
    setRoomError("");
    if (!showRoomPlan) return;
    const controller = new AbortController();
    loadRoomRehearsal(controller.signal).then(
      plan => { if (!controller.signal.aborted) setRoomPlan(plan); },
      error => { if (!controller.signal.aborted) setRoomError(error instanceof Error ? error.message : String(error)); },
    );
    return () => controller.abort();
  }, [showRoomPlan, roomRefresh]);
  const waitingForRoom = showRoomPlan && (!roomPlan || roomPlan.blocked.length > 0);
  const usingPins = Boolean(onSendPinned) && !override && (smart?.pinnedTargets.length ?? 0) > 0;
  const recipients = route ? missionRecipients(route, profiles, chief, usingPins ? smart?.pinnedTargets : []) : [];
  const missingRecipient = Boolean(route && route.to !== "chats" && !recipients.length);
  const label = (r: Route) => {
    if (r.to === "code") {
      const base = `Code${r.cwd ? ` · ${folderName(r.cwd)}` : ""}`;
      const agent = r.profileId ? profiles.find((p) => p.id === r.profileId)?.name : null;
      return agent && r.profileId !== lastCode.profileId ? `${base} → ${agent}` : base;
    }
    return r.to === "chats" ? "Chats room" : profiles.find((p) => p.id === r.profileId)?.name ?? "Agent";
  };

  const choices: Route[] = useMemo(() => {
    const base: Route[] = [
      { to: "code", cwd: lastCode.cwd, profileId: lastCode.profileId, why: "Your pick" },
      { to: "chats", why: "Your pick" },
      ...profiles.slice(0, 12).map((p) => ({ to: "agent" as const, profileId: p.id, why: "Your pick" })),
    ];
    if (route?.to === "code" && route.profileId && route.profileId !== lastCode.profileId) {
      base.unshift({ to: "code", cwd: route.cwd, profileId: route.profileId, why: route.why });
    }
    return base;
  }, [lastCode.cwd, lastCode.profileId, profiles, route]);

  const toggleAttach = (path: string) => {
    setAttachedPaths((prev) => (prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]));
  };

  const buildPromptWithMemory = async (raw: string): Promise<string> => {
    if (!attachedPaths.length) return raw;
    const sections: string[] = [];
    for (const path of attachedPaths) {
      try {
        const page = await readMemoryPage(path);
        if (page.ok && page.body.trim()) {
          sections.push(`[ai-memory: ${page.title} (${path})]\n${page.body.trim().slice(0, 2400)}`);
        }
      } catch {
        // fail-open
      }
    }
    return sections.length ? `${sections.join("\n\n")}\n\n${raw}` : raw;
  };

  const send = async () => {
    if (!route || !text.trim() || busy || missingRecipient || waitingForRoom) return;
    setBusy(true);
    setError(null);
    try {
      const rawPayload = await buildPromptWithMemory(contextPayload(text.trim(), attachedContext));
      const payload = specMode ? `${SPEC_MODE_PREFIX}${rawPayload}` : rawPayload;
      if (usingPins && onSendPinned && smart?.pinnedTargets.length) {
        await onSendPinned(payload, smart.pinnedTargets.map((p) => p.id));
      } else if (complexityRoute && route.to === "agent" && complexityRoute.failover.length > 0) {
        const outcome = await sendWithFailover({
          primary: complexityRoute.chosen,
          failover: complexityRoute.failover,
          attempt: (profile, failoverWhy) =>
            onSend(payload, {
              to: "agent",
              profileId: profile.id,
              why: failoverWhy ?? route.why,
              ...(specMode ? { specMode: true } : {}),
            }),
        });
        if (outcome.failedOverFrom) {
          toast(`${outcome.failedOverFrom.name} unavailable; delivered to ${outcome.deliveredTo.name}.`);
        }
      } else {
        const nextRoute: Route = showRoomPlan && roomPlan && route.to === "chats"
          ? { ...route, rehearsalKey: roomPlan.key }
          : route.to === "chats"
            ? route
            : { ...route, ...(specMode ? { specMode: true } : {}) };
        await onSend(payload, nextRoute);
      }
      onSendFailed?.(null);
      setText("");
      setOverride(null);
      setHits([]);
      setAttachedPaths([]);
      setContextId(null);
      setShowContext(false);
      setCapture(null);
      setMissionTracks(null);
      setRehearsing(false);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      onSendFailed?.({ target: label(route), error: msg, prompt: text.trim().slice(0, 120), at: Date.now() });
      if (showRoomPlan) refreshRoom(n => n + 1);
    } finally {
      setBusy(false);
    }
  };
  sendNowRef.current = () => { if (!rehearsing) void send(); };
  useEffect(() => {
    if (wasRecording.current && !dictation.recording && handsFree && text.trim() && !rehearsing && !attachedContext) {
      const t = window.setTimeout(() => sendNowRef.current(), 250);
      wasRecording.current = false;
      return () => window.clearTimeout(t);
    }
    wasRecording.current = dictation.recording;
    return undefined;
  }, [dictation.recording, handsFree, text, rehearsing, attachedContext]);

  const toggleHandsFree = () => {
    setHandsFree((prev) => {
      const next = !prev;
      try { localStorage.setItem("kerr.voiceHandsFree", next ? "on" : "off"); } catch { /* ignore */ }
      return next;
    });
  };

  const openMissionSplit = () => {
    const tracks = proposeMissionSplit({
      goal: text.trim(),
      profiles,
      chief,
      org,
      planRates,
      pinnedIds,
    });
    if (tracks.length) setMissionTracks(tracks);
  };

  const launchMission = async () => {
    if (!missionTracks?.length || !onLaunchMission || busy) return;
    setBusy(true);
    setError(null);
    try {
      const memPrefix = attachedPaths.length ? await buildPromptWithMemory("") : "";
      const enriched = missionTracks.map(track => {
        const prompt = contextPayload(track.prompt, attachedContext);
        return { ...track, prompt: [memPrefix.trim(), prompt].filter(Boolean).join("\n\n") };
      });
      await onLaunchMission(enriched);
      setRehearsing(false);
      setText("");
      setOverride(null);
      setHits([]);
      setAttachedPaths([]);
      setContextId(null);
      setShowContext(false);
      setCapture(null);
      setMissionTracks(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const quotaWarn = !override ? smart?.quotaWarning ?? null : null;
  const captureDraft = (kind: Capture["kind"]) => {
    try {
      const raw = text.trim();
      saveCapture(localStorage, kind, raw);
      setCapture({ kind, text: raw });
      setError(null);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Kerr couldn’t save this draft.");
    }
  };
  const canSplit = Boolean(onLaunchMission) && text.trim().length >= 12 && profiles.length >= 2;

  return (
    <form className="ask-box" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <div className="composer-box">
        <textarea
          rows={1}
          dir="auto"
          ref={askInput}
          value={text}
          placeholder={usingPins ? `Send directly to ${smart!.pinnedTargets.map((p) => p.name).join(", ")}…` : placeholder}
          aria-label="Ask Kerr"
          onFocus={() => {
            if (rehearsing || warmFor) return;
            const focusRoute = override ?? smartRouteAsk({ text: "hi", profiles, chief, lastCode, org, planRates, pinnedIds, speeds }).route;
            if (focusRoute.to === "agent") warmAskAhead(focusRoute.profileId);
          }}
          onChange={(e) => {
            setText(e.target.value);
            if (!e.target.value.trim()) {
              setOverride(null);
              setMissionTracks(null);
              setRehearsing(false);
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (!rehearsing) void send();
            }
          }}
        />
        <div className="composer-bar">
          <span className="composer-bar-note quiet">{busy ? "Sending…" : "Kerr sends it to the right agent"}</span>
        {dictation.ready && (
          <button
            type="button"
            className={`mic-btn${dictation.recording ? " on" : ""}${handsFree ? " handsfree" : ""}`}
            aria-pressed={dictation.recording}
            aria-label={dictation.recording ? "Stop voice command" : "Voice command"}
            title={dictation.recording ? "Stop listening" : handsFree ? "Hands-free voice command (auto-sends when done)" : "Voice command (dictate to Ask Kerr)"}
            onClick={dictation.toggle}
          >
            <Icon.Mic size={15} aria-hidden />
          </button>
        )}
        <button className={`primary send-btn${busy ? " is-busy" : ""}`} aria-label={busy ? "Sending" : "Send"} aria-busy={busy} disabled={!text.trim() || busy || missingRecipient || waitingForRoom}>
          <Icon.ArrowUp size={15} strokeWidth={2.25} aria-hidden />
        </button>
        </div>
      </div>
      {text.trim() && <div className="ask-local-actions">
        <details>
          <summary>Draft actions</summary>
          <div className="founder-actions">
            <button type="button" className="ghost small" disabled={busy || (capture?.kind === "note" && capture.text === text.trim())} onClick={() => captureDraft("note")}>Save note</button>
            <button type="button" className="ghost small" disabled={busy || (capture?.kind === "task" && capture.text === text.trim())} onClick={() => captureDraft("task")}>Add personal task</button>
            <label>Send to agent{" "}
              <select aria-label="Send to agent" value={override?.to === "agent" ? override.profileId : ""}
                onChange={event => {
                  const id = event.target.value;
                  if (profiles.some(profile => profile.id === id)) setOverride({ to: "agent", profileId: id, why: "Your pick" });
                  else setOverride(null);
                }}>
                <option value="">Choose agent</option>
                {profiles.map(profile => <option key={profile.id} value={profile.id}>{displayName(profile.name)}</option>)}
              </select>
            </label>
          </div>
        </details>
        {capture?.text === text.trim() && <span role="status" className="quiet">{capture.kind === "note" ? "Note saved" : "Personal task saved"}</span>}
      </div>}
      {attachedContext && <div className="ask-context">
        <button type="button" className="ask-chip" aria-expanded={showContext} onClick={() => setShowContext(current => !current)}>
          {attachedContext.title}
        </button>
        <button type="button" className="link" onClick={() => { setContextId(null); setShowContext(false); }}>Remove context</button>
        {showContext && <pre aria-label="Attached context preview">{contextSection(attachedContext)}</pre>}
      </div>}
      {dictation.ready && (dictation.recording || handsFree) && (
        <div className="voice-bar">
          <span className="quiet">{dictation.recording ? "Listening…" : "Voice ready"}</span>
          <button type="button" className={`voice-handsfree${handsFree ? " on" : ""}`} onClick={toggleHandsFree} aria-pressed={handsFree}>
            Hands-free auto-send: {handsFree ? "On" : "Off"}
          </button>
        </div>
      )}

      {usingPins && smart && (
        <div className="ask-pins" aria-label="Pinned Brain targets">
          <span className="quiet">Targeted:</span>
          {smart.pinnedTargets.map((p) => (
            <span key={p.id} className="ask-chip pin">
              {p.name}
              {onUnpin && (
                <button type="button" onClick={() => onUnpin(p.id)} aria-label={`Unpin ${p.name}`}>×</button>
              )}
            </span>
          ))}
          {onClearPins && (
            <button type="button" className="ask-link-btn" onClick={onClearPins}>Clear</button>
          )}
        </div>
      )}

      {route && text.trim() && (
        <div className="ask-route">
          {!usingPins && (
            <>
              <span>Goes to</span>
              <select
                value={choices.findIndex(
                  (c) =>
                    c.to === route.to
                    && (c.to === "chats" || (route.to !== "chats" && c.profileId === route.profileId)),
                )}
                aria-label="Where it goes"
                onChange={(e) => setOverride(choices[Number(e.target.value)] ?? null)}
              >
                {choices.map((c, i) => (
                  <option key={i} value={i}>{label(c)}</option>
                ))}
              </select>
              <span className="quiet">{override ? (override.why && override.why !== "Your pick" ? override.why : "your pick") : route.why}</span>
              {!complexityRoute && suggestedRoute && (route.to !== "agent" || route.profileId !== suggestedRoute.chosen.id) && (
                <button
                  type="button"
                  className="ask-chip"
                  data-testid="ask-suggested-route"
                  title={`${suggestedRoute.reason}${suggestedRoute.excluded.length ? ` · Filtered: ${suggestedRoute.excluded.map((e) => `${e.name} (${e.reason})`).join("; ")}` : ""}`}
                  onClick={() => setOverride({ to: "agent", profileId: suggestedRoute.chosen.id, why: suggestedRoute.suggestedLabel })}
                >
                  {suggestedRoute.suggestedLabel}
                </button>
              )}
              {!complexityRoute && suggestedRoute && route.to === "agent" && route.profileId === suggestedRoute.chosen.id && (
                <span className="quiet" data-testid="ask-suggested-sample">
                  · n={suggestedRoute.sampleSize}{suggestedRoute.latencyMs !== null ? `, ${suggestedRoute.latencyMs}ms` : ""} ({suggestedRoute.uncertainty} uncertainty)
                </span>
              )}
            </>
          )}

          {quotaWarn && (
            <button
              type="button"
              className="ask-chip warn"
              title={`${quotaWarn.companyName} ${quotaWarn.gaugeLabel} is at ${quotaWarn.usedPercent}%`}
              onClick={() => {
                if (quotaWarn.suggestedProfile) {
                  setOverride(
                    route.to === "code"
                      ? { to: "code", cwd: route.cwd, profileId: quotaWarn.suggestedProfile.id, why: `Shifted from ${quotaWarn.companyName} (${quotaWarn.usedPercent}%)` }
                      : { to: "agent", profileId: quotaWarn.suggestedProfile.id, why: `Shifted from ${quotaWarn.companyName} (${quotaWarn.usedPercent}%)` },
                  );
                }
              }}
            >
              {quotaWarn.companyName} {quotaWarn.usedPercent}%
              {quotaWarn.suggestedProfile ? ` → Shift to ${displayName(quotaWarn.suggestedProfile.name)}` : " (saturated)"}
            </button>
          )}

          {canSplit && (
            <button
              type="button"
              className={`ask-chip split${missionTracks ? " on" : ""}`}
              onClick={() => (missionTracks ? setMissionTracks(null) : openMissionSplit())}
            >
              {missionTracks ? "Hide Mission Split" : `Split into Mission`}
            </button>
          )}
          <button type="button" className={`ask-chip${autoRoute ? " on" : ""}`} data-testid="auto-route-toggle" aria-pressed={autoRoute}
            title="Opt-in complexity router: sends routine asks to fast free/local bots and deep tasks to frontier bots with automatic failover"
            onClick={toggleAutoRoute}>{autoRoute ? "Auto Route: ON" : "Auto Route"}</button>
          <button type="button" className={`ask-chip${specMode ? " on" : ""}`} data-testid="spec-mode-toggle" aria-pressed={specMode}
            title="Plan first: bot outputs files and steps and waits for approval before editing"
            onClick={toggleSpecMode}>{specMode ? "Spec: ON" : "Spec"}</button>
          <button type="button" className="ask-chip" aria-expanded={rehearsing} aria-controls="brain-rehearsal"
            onClick={() => setRehearsing(!rehearsing)}>{rehearsing ? "Close rehearsal" : "Rehearse"}</button>
        </div>
      )}

      {rehearsing && route && text.trim() && (
        <section id="brain-rehearsal" className="mission-sheet brain-rehearsal" aria-label="Mission rehearsal">
          <div className="mission-sheet-head"><strong>Mission rehearsal</strong><span className="quiet">Preview only · 0 model calls</span></div>
          {contextChoices.length > 0 && <div className="ask-context-picker">
            <label>Attach current context{" "}
              <select aria-label="Attach current context" value={attachedContext?.id ?? ""} onChange={event => {
                setContextId(event.target.value || null);
                setShowContext(true);
              }}>
                <option value="">No context attached</option>
                {contextChoices.map(source => <option key={source.id} value={source.id} disabled={source.health === "unavailable"}>{source.title}</option>)}
              </select>
            </label>
            {attachedContext && <pre aria-label="Exact context sent">{contextSection(attachedContext)}</pre>}
          </div>}
          <dl>
            <dt>On Send</dt>
            <dd>{usingPins ? `Start ${recipients.length} agent session${recipients.length === 1 ? "" : "s"}. Each receives this request.`
              : route.to === "chats" ? "Create a Chats room and start a question with its saved or default seats. The room checks billing before any model answers."
              : route.to === "code" ? `Start a Code session${route.cwd ? ` ${route.inPlace ? "directly in" : "in a separate copy of"} ${folderName(route.cwd)}` : " in the agent’s workspace"}.`
              : "Start an agent session and send this request."}</dd>
            {recipients.map(p => {
              const model = cachedModels().find(m => m.instanceId === p.engine && m.model === p.model);
              const payer = PAYER_LABEL[catalogPayer(cachedModels(), { instanceId: p.engine, model: p.model })];
              return <div className="rehearsal-recipient" key={p.id}><dt>{displayName(p.name)}</dt>
                <dd>{p.model || "Engine default"} · {model?.engine ?? p.engine} · {payer}. Profile permission: {p.approvalMode}.</dd></div>;
            })}
            {missingRecipient && <><dt>Blocked</dt><dd>Add an agent in Agents or choose a different destination.</dd></>}
            {route.to === "code" && route.cwd && <><dt><label htmlFor="brain-rehearsal-folder">Project folder</label></dt><dd>
              <span title={route.cwd}>{folderName(route.cwd)}</span>{" "}
              <select id="brain-rehearsal-folder" value={route.inPlace ? "folder" : "copy"}
                onChange={e => setOverride({ ...route, inPlace: e.target.value === "folder" })}>
                <option value="copy">Separate copy</option><option value="folder">This folder</option>
              </select>
            </dd></>}
            {route.to === "chats" && <><dt>Room membership</dt><dd>
              {roomError ? <><span role="alert">{roomError}</span>{" "}<button type="button" className="link" onClick={() => refreshRoom(n => n + 1)}>Retry</button></>
                : !roomPlan ? "Checking room seats…" : <>
                  <strong>{MODE_LABEL[roomPlan.mode]}</strong>
                  <ul>{roomPlan.seats.map(({ member, family, payer, reason }, index) => <li key={member.seatId ?? `${member.instanceId}:${index}`}>
                    {member.seatName ?? member.engine} · {member.label} · {family} · {PAYER_LABEL[payer]}{reason ? ` · ${reason}` : ""}
                  </li>)}</ul>
                  {roomPlan.blocked.length > 0 && <p role="alert">{roomPlan.blocked.join(" ")}</p>}
                </>}
            </dd></>}
            {quotaWarn && <><dt>Quota</dt><dd>{quotaWarn.companyName} {quotaWarn.gaugeLabel}: {quotaWarn.usedPercent}% used. {quotaWarn.suggestedProfile ? `Use Shift to select ${displayName(quotaWarn.suggestedProfile.name)}.` : "No alternate agent was suggested."}</dd></>}
            <dt>Context</dt><dd>{attachedPaths.length ? `${attachedPaths.length} selected memory page${attachedPaths.length === 1 ? "" : "s"} will be requested on Send.` : "Draft only."}{route.to === "code" && route.cwd ? " Kerr also checks for a project memory briefing." : ""}{omittedContexts.length > 0 ? ` (${omittedContexts.length} unavailable context ${omittedContexts.length === 1 ? "source" : "sources"} omitted.)` : ""}</dd>
          </dl>
          <p className="quiet">You can edit the draft or change the destination here. Choose Send to start.</p>
        </section>
      )}
      {omittedContexts.length > 0 && (
        <div className="ask-omitted-context" role="status">
          <button
            type="button"
            className="ask-link-btn"
            aria-expanded={showOmittedContext}
            onClick={() => setShowOmittedContext((v) => !v)}
          >
            {omittedContexts.length} context {omittedContexts.length === 1 ? "item" : "items"} omitted
          </button>
          {showOmittedContext && (
            <ul className="quiet">
              {omittedContexts.map((src) => (
                <li key={src.id}><strong>{src.title}</strong>: {src.detail}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {hits.length > 0 && text.trim() && (
        <div className="ask-recall" aria-label="Matching ai-memory pages">
          <span className="quiet">Memory:</span>
          {hits.map((hit) => {
            const on = attachedPaths.includes(hit.path);
            return (
              <button
                key={hit.path}
                type="button"
                className={`ask-chip mem${on ? " on" : ""}`}
                title={hit.excerpt || hit.path}
                onClick={() => toggleAttach(hit.path)}
              >
                {on ? "✓ " : "+ "}
                {hit.title}
              </button>
            );
          })}
        </div>
      )}

      {missionTracks && (
        <div className="mission-sheet" role="region" aria-label="1-Prompt Mission Split">
          <div className="mission-sheet-head">
            <strong>1-Prompt Mission Split</strong>
            <span className="quiet">{missionTracks.length} parallel tracks · edit before launching</span>
            <button type="button" className="ask-link-btn" onClick={() => setMissionTracks(null)}>Close</button>
          </div>
          <div className="mission-tracks">
            {missionTracks.map((track, idx) => (
              <div key={track.id} className="mission-track">
                <div className="mission-track-bar">
                  <span className="mission-role">{track.role}</span>
                  <select
                    aria-label={`Agent for ${track.role}`}
                    value={track.profileId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setMissionTracks((prev) =>
                        prev ? prev.map((t, i) => (i === idx ? { ...t, profileId: nextId } : t)) : null,
                      );
                    }}
                  >
                    {profiles.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                  <select
                    aria-label={`Workspace for ${track.role}`}
                    value={track.to}
                    onChange={(e) => {
                      const nextTo = e.target.value === "code" ? "code" : "agent";
                      setMissionTracks((prev) =>
                        prev ? prev.map((t, i) => (i === idx ? { ...t, to: nextTo } : t)) : null,
                      );
                    }}
                  >
                    <option value="code">Code</option>
                    <option value="agent">Agent</option>
                  </select>
                  {missionTracks.length > 2 && (
                    <button
                      type="button"
                      className="mission-rm"
                      aria-label={`Remove ${track.role}`}
                      onClick={() => setMissionTracks((prev) => (prev ? prev.filter((_, i) => i !== idx) : null))}
                    >
                      ×
                    </button>
                  )}
                </div>
                <textarea
                  rows={2}
                  value={track.prompt}
                  aria-label={`Prompt for ${track.role}`}
                  onChange={(e) => {
                    const val = e.target.value;
                    setMissionTracks((prev) =>
                      prev ? prev.map((t, i) => (i === idx ? { ...t, prompt: val } : t)) : null,
                    );
                  }}
                />
              </div>
            ))}
          </div>
          <div className="mission-sheet-foot">
            <button
              type="button"
              className="ghost small"
              onClick={() => {
                const fallback = profiles[missionTracks.length % profiles.length];
                if (!fallback) return;
                setMissionTracks((prev) =>
                  prev
                    ? [
                        ...prev,
                        {
                          id: `track-${Date.now()}`,
                          role: `Track ${prev.length + 1}`,
                          title: `Track ${prev.length + 1}`,
                          profileId: fallback.id,
                          to: "agent",
                          prompt: text.trim(),
                        },
                      ]
                    : null,
                );
              }}
            >
              + Add track
            </button>
            <button type="button" className="primary small" disabled={busy} onClick={() => void launchMission()}>
              {busy ? "Launching…" : `Launch Mission (${missionTracks.length} agents)`}
            </button>
          </div>
        </div>
      )}

      {error && <p className="error">{error}</p>}
    </form>
  );
}
