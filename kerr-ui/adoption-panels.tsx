import { useEffect, useState } from "react";
import { ComputerPanel } from "@/components/lazy-screens";
import { useStoreSelector } from "@/state/store-select";
import { LazyStoreHost } from "./LazyStoreHost";
import type { KerrSettingsPage } from "./app-settings-pages";
import { createAgent } from "./agents-api";
import { createRoutine } from "./routines-client";
import { saveMemoryPage } from "./ai-memory-client";
import { toast } from "./Toasts";
import { createSession, interrupt, refresh, rosterNow, sendGoal, useKerr, type Profile } from "./client";
import { GoalContractsPanel } from "./GoalContractsPanel";
import {
  contractPrompt,
  createGoalContract,
  loadGoalContracts,
  saveGoalContracts,
  type GoalContract,
} from "./goal-contract";
import { LearningReviewPanel } from "./LearningReviewPanel";
import { SkillCuratorPanel } from "./SkillCuratorPanel";
import {
  addSkillSuggestion,
  decideSkillSuggestion,
  loadSkillSuggestions,
  saveSkillSuggestions,
  skillMarkdown,
  type SkillSuggestion,
} from "./learning-review";
import { LiveDesktopsPanel } from "./LiveDesktopsPanel";
import { PacksPanel } from "./PacksPanel";
import { installPack, type PackInstallResult } from "./pack-installer";
import type { PackManifest, PackSkill } from "./packs";
import { SignalRadar } from "./SignalRadar";
import { scanSignals, type Signal } from "./signals-client";
import type { WorkLedgerRecord } from "../shared/work-ledger";

function skillSlug(value: string): string {
  return value.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64) || "skill";
}

async function installSkillFor(profileId: string, skill: PackSkill): Promise<void> {
  const name = skillSlug(skill.name);
  const text = skillMarkdown({ title: skill.name, body: skill.body });
  const response = await fetch(`/api/bots/${encodeURIComponent(profileId)}/skill-template`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, text, source: "kerr-pack", enabled: false }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : `HTTP ${response.status}`);
}

export function PacksPanelConnected({ profiles, onInstalled }: { profiles: Profile[]; onInstalled?: () => void }) {
  const install = async (manifest: PackManifest, profileId: string): Promise<PackInstallResult> => {
    if (!rosterNow().profiles.some(profile => profile.id === profileId)) throw new Error("Choose an available agent.");
    const run = () => {
      const storageKey = "kerr.packProgress.v1";
      let completed = new Set<string>();
      try {
        const recorded: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
        if (Array.isArray(recorded)) completed = new Set(recorded.filter(key => typeof key === "string" && /^kerr-pack-[a-f0-9]{32}$/.test(key)));
      } catch { /* receipts are optional for retry-safe server assets */ }
      return installPack(manifest, {
        createAgent: (agent, key) => createAgent(agent, key),
        createRoutine: (routine, packId) => createRoutine({
          name: routine.name,
          prompt: routine.prompt,
          botId: profileId,
          schedule: { type: "cron", expression: routine.schedule, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" },
          enabled: false,
          packId,
        }),
        installSkill: (skill) => installSkillFor(profileId, skill),
        saveMemoryPage: async (page) => {
          const result = await saveMemoryPage(page);
          if (!result.ok) throw new Error(result.error ?? "Memory is unavailable");
        },
      }, { ownerId: profileId, completed, markCompleted: key => {
        completed.add(key);
        try { localStorage.setItem(storageKey, JSON.stringify([...completed])); } catch { /* session continues */ }
      } });
    };
    const result = await (navigator.locks ? navigator.locks.request("kerr.pack-install", run) : run());
    await refresh();
    onInstalled?.();
    if (result.failed.length) toast(`${result.failed.length} pack items failed`, { tone: "error" });
    else toast(`${manifest.name} pack installed`);
    return result;
  };
  return <PacksPanel owners={profiles} onInstall={install} />;
}

function DesktopForProfile({ profileId }: { profileId: string }) {
  const bot = useStoreSelector((state) => state.bots.find((item) => item.id === profileId) ?? null);
  if (!bot) return <p className="quiet">Loading this agent’s desktop…</p>;
  return <ComputerPanel bot={bot} />;
}

function LiveDesktopsWithStore({ profiles }: { profiles: Profile[] }) {
  const sessions = useKerr((state) => state.sessions);
  const hostControl = useStoreSelector((state) => state.computerControl);
  return (
    <LiveDesktopsPanel
      profiles={profiles}
      sessions={sessions}
      hostControlByBot={hostControl}
      renderDesktop={(profileId) => <DesktopForProfile profileId={profileId} />}
    />
  );
}

export function LiveDesktopsPanelConnected({
  profiles,
  onOpenSettings,
}: {
  profiles: Profile[];
  onOpenSettings: (page: KerrSettingsPage, anchor?: string) => void;
}) {
  return (
    <LazyStoreHost onOpenSettings={onOpenSettings}>
      <LiveDesktopsWithStore profiles={profiles} />
    </LazyStoreHost>
  );
}

export function SignalRadarPanelConnected() {
  const [query, setQuery] = useState("AI agents");
  const [lastScan, setLastScan] = useState<{ topic: string; result: Awaited<ReturnType<typeof scanSignals>> } | null>(null);
  const [scanning, setScanning] = useState(false);
  const scan = async () => {
    const topic = query.trim();
    if (!topic || scanning) return;
    setScanning(true);
    try {
      const result = await scanSignals(topic);
      setLastScan({ topic, result });
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { tone: "error" });
    } finally {
      setScanning(false);
    }
  };
  const save = async (signal: Signal) => {
    const result = await saveMemoryPage({
      title: signal.title,
      body: `# ${signal.title}\n\nSource: ${signal.source}\nPublished: ${signal.publishedAt}\n${signal.url}`,
      tags: ["signal", signal.source.toLowerCase()],
    });
    if (result.ok) toast("Signal saved to memory");
    else toast(result.error ?? "Could not save signal", { tone: "error" });
  };
  return (
    <div className="signal-radar-panel">
      <div className="row-fields">
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Signal topic"
          placeholder="Topic to scan"
          maxLength={120}
        />
      </div>
      <SignalRadar signals={lastScan?.topic === query.trim() ? lastScan.result.signals : []}
        scan={lastScan?.topic === query.trim() ? lastScan.result : null} scanning={scanning}
        onScan={() => void scan()} onSave={(signal) => void save(signal)} />
    </div>
  );
}

export function GoalContractsPanelConnected({
  profiles,
  defaultCwd,
  onOpen,
  initialGoalId,
}: {
  profiles: Profile[];
  defaultCwd: string | null;
  onOpen: (threadId: string) => void;
  initialGoalId?: string;
}) {
  const [contracts, setContracts] = useState<GoalContract[]>(loadGoalContracts);
  const [workStates, setWorkStates] = useState<Record<string, WorkLedgerRecord | null>>({});
  useEffect(() => { saveGoalContracts(contracts); }, [contracts]);
  useEffect(() => {
    let live = true;
    const profileId = profiles.find((profile) => profile.chief)?.id ?? profiles[0]?.id;
    const threadIds = [...new Set(contracts.map((contract) => contract.threadId).filter((id): id is string => Boolean(id)))];
    if (!profileId || !threadIds.length) { setWorkStates({}); return; }
    const load = async () => {
      const entries = await Promise.all(threadIds.map(async (threadId) => {
        try {
          const response = await fetch(`/api/kerr/work-ledger?botId=${encodeURIComponent(profileId)}&threadId=${encodeURIComponent(threadId)}`);
          if (!response.ok) return [threadId, null] as const;
          const body = await response.json() as { record?: WorkLedgerRecord | null };
          return [threadId, body.record ?? null] as const;
        } catch {
          return [threadId, null] as const;
        }
      }));
      if (live) setWorkStates(Object.fromEntries(entries));
    };
    void load();
    const timer = window.setInterval(() => void load(), 5_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [contracts, profiles]);
  const change = (next: GoalContract[]) => setContracts(saveGoalContracts(next));
  const act = async (contract: GoalContract, action: "start" | "pause" | "stop") => {
    const profileId = profiles.find((profile) => profile.chief)?.id ?? profiles[0]?.id;
    if (!profileId) {
      toast("Add an agent before starting a goal.", { tone: "error" });
      return;
    }
    if (action === "stop") {
      if (contract.threadId) await interrupt(profileId, contract.threadId).catch(() => undefined);
      change(contracts.map((item) => item.id === contract.id
        ? { ...item, threadId: undefined, checks: item.checks.map((check) => ({ ...check, status: "pending" })) }
        : item));
      return;
    }
    if (action === "pause") {
      if (contract.threadId) await interrupt(profileId, contract.threadId).catch(() => undefined);
      change(contracts.map((item) => item.id === contract.id
        ? { ...item, checks: item.checks.map((check) => check.status === "running" ? { ...check, status: "pending" } : check) }
        : item));
      return;
    }
    try {
      const threadId = contract.threadId ?? await createSession(profileId, contract.title, defaultCwd ?? undefined);
      if (contract.gateCommand) {
        const response = await fetch("/api/kerr/goal-gates", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            threadId,
            command: contract.gateCommand,
            cwd: defaultCwd ?? ".",
            freezePaths: contract.freezePaths ?? [],
          }),
        });
        const body = await response.json().catch(() => null) as { error?: string } | null;
        if (!response.ok) throw new Error(body?.error ?? `Could not save the verification gate (HTTP ${response.status})`);
      }
      const running = { ...contract, threadId, checks: contract.checks.map((check, index) => index === 0 ? { ...check, status: "running" as const } : check) };
      change(contracts.map((item) => item.id === contract.id ? running : item));
      await sendGoal(profileId, threadId, contractPrompt(running), {
        maxTurns: running.maxTurns,
        ...(running.budget > 0 ? { budgetUsd: running.budget } : {}),
      });
      onOpen(threadId);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { tone: "error" });
    }
  };
  return <GoalContractsPanel contracts={contracts} onChange={change} onStart={(contract, action) => void act(contract, action)} workStates={workStates} initialGoalId={initialGoalId} />;
}

export function LearningReviewSection({ profiles }: { profiles: Profile[] }) {
  const [suggestions, setSuggestions] = useState<SkillSuggestion[]>(loadSkillSuggestions);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  useEffect(() => { saveSkillSuggestions(suggestions); }, [suggestions]);
  const update = (next: SkillSuggestion[]) => setSuggestions(saveSkillSuggestions(next));
  const suggest = () => {
    if (!title.trim()) return;
    update(addSkillSuggestion(suggestions, { title, body }));
    setTitle("");
    setBody("");
  };
  const approve = async (id: string) => {
    const suggestion = suggestions.find((item) => item.id === id);
    const profileId = profiles[0]?.id;
    if (!suggestion || !profileId) return;
    try {
      await installSkillFor(profileId, { name: suggestion.title, body: suggestion.body });
      update(decideSkillSuggestion(suggestions, id, "approved"));
      toast("Skill installed disabled. Review it in Agent Settings.");
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), { tone: "error" });
    }
  };
  const copy = async (suggestion: SkillSuggestion) => {
    try {
      await navigator.clipboard.writeText(skillMarkdown(suggestion));
      toast("SKILL.md copied");
    } catch {
      toast("Could not copy the skill", { tone: "error" });
    }
  };
  return (
    <div className="learning-review-section">
      <SkillCuratorPanel />
      <div className="bench-form">
        <input value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Skill name" aria-label="Skill name" />
        <textarea rows={3} value={body} onChange={(event) => setBody(event.target.value)} placeholder="What the skill should do" aria-label="Skill instructions" />
        <button type="button" className="ghost small" disabled={!title.trim()} onClick={suggest}>Suggest skill</button>
      </div>
      <LearningReviewPanel
        suggestions={suggestions}
        onReview={(id) => void approve(id)}
        onReject={(id) => update(decideSkillSuggestion(suggestions, id, "rejected"))}
        onCopy={(suggestion) => void copy(suggestion)}
      />
    </div>
  );
}

export function createContractForTest(title: string, goal: string): GoalContract {
  return createGoalContract({ title, goal, checks: ["Tests pass"] });
}
