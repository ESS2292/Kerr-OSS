// An agent's settings as Kerr pages: a section list on the left and the chosen section on the right. Each section is
// MausBot's own working section (same hooks and saves), without the side-panel dialog around it.
import { useRef, useState, type ComponentProps } from "react";
import type { Bot } from "@/state/store";
import { BOT_SECTIONS, sectionLabel, type BotSectionEntry } from "@/components/bot-settings/sections";
import { useBotSettingsDerived } from "@/components/bot-settings/useBotSettingsDerived";
import { OverviewSection } from "@/components/bot-settings/OverviewSection";
import { IdentitySection } from "@/components/bot-settings/IdentitySection";
import { SlackSection } from "@/components/bot-settings/SlackSection";
import { useSlackManagementUrl } from "@/components/bot-settings/useSlackManagement";
import { SoulSection } from "@/components/bot-settings/SoulSection";
import { SkillsSection } from "@/components/bot-settings/SkillsSection";
import { MemorySection } from "@/components/bot-settings/MemorySection";
import { RoutinesSection } from "@/components/bot-settings/RoutinesSection";
import { AccessSection } from "@/components/bot-settings/AccessSection";
import { ModelSection } from "@/components/bot-settings/ModelSection";
import { PermissionsSection } from "@/components/bot-settings/PermissionsSection";
import { VoiceSection } from "@/components/bot-settings/VoiceSection";
import { HistorySection } from "@/components/bot-settings/HistorySection";
import { UsageSection } from "@/components/bot-settings/UsageSection";
import { VisibilitySection } from "@/components/bot-settings/VisibilitySection";
import { HistoryRollbackDialog, useBotHistory, useBotOverview } from "@/components/bot-settings/useBotOverview";
import { LibraryTab } from "@/components/bot-panel/LibraryTab";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { useTeamName } from "@/components/bot-access/ShareBotButton";
import { useStoreDispatch, useStoreSelector } from "@/state/store-select";
import { Skeleton } from "./EmptyState";

type SectionId = BotSectionEntry["id"];
/** One plain line for the sections whose names are playful, shown under the name in the list and as its tooltip. */
const SECTION_SUB: Partial<Record<string, string>> = {
  soul: "Who it is and the rules it never breaks",
  library: "Files it keeps and reads",
  routines: "Work it does on a schedule",
};
export type SettingsSection = SectionId;

function MovingIdentitySection(props: Omit<ComponentProps<typeof IdentitySection>, "mascotMotion">) {
  const mascotMotion = useStoreSelector((s) => (s.mascotMotion?.botId === props.bot.id ? s.mascotMotion : null));
  return <IdentitySection {...props} mascotMotion={mascotMotion} />;
}

export function AgentSettings({ agentId, initial = "overview", onClose, onArchive, onDelete }: {
  agentId: string; initial?: SectionId; onClose: () => void; onArchive?: () => void; onDelete?: () => void;
}) {
  const bot = useStoreSelector((s) => s.bots.find((b) => b.id === agentId) ?? null);
  if (!bot) return <div className="agent-chat loading"><Skeleton label="Loading settings" lines={5} /></div>;
  return <SettingsPages key={bot.id} bot={bot} initial={initial} onClose={onClose} onArchive={onArchive} onDelete={onDelete} />;
}

function SettingsPages({ bot, initial, onClose, onArchive, onDelete }: {
  bot: Bot; initial: SectionId; onClose: () => void; onArchive?: () => void; onDelete?: () => void;
}) {
  const dispatch = useStoreDispatch();
  const [section, setSection] = useState<SectionId>(initial);
  const derived = useBotSettingsDerived(bot);
  const runs = useStoreSelector((s) => s.routineRuns);
  const slackUrl = useSlackManagementUrl(bot.id);
  const ownerOrAdmin = useOwnerOrAdmin();
  const teamName = useTeamName();
  const pageRef = useRef<HTMLElement | null>(null);
  const sections = BOT_SECTIONS
    .filter((entry) => entry.id !== "slack" || slackUrl !== null)
    .filter((entry) => entry.id !== "visibility" || (!window.ogb && ownerOrAdmin === true && !teamName));
  const { overview, overviewError, prompt, promptError } = useBotOverview(bot, { overview: section === "overview", prompt: section === "overview" });
  const history = useBotHistory(bot, section === "history");

  const body = (() => {
    switch (section) {
      case "overview":
        return overview === null && overviewError ? <p className="quiet">The overview could not load. Try again in a moment.</p> : (
          <OverviewSection overview={overview} refreshError={overview !== null && overviewError} prompt={prompt} promptError={promptError}
            onOpen={(target) => setSection(target as SectionId)}
            onSetup={derived.canCoordinate && !bot.busy ? () => { onClose(); dispatch({ type: "send", botId: bot.id, text: "/setup", threadId: bot.threadId }); } : undefined} />
        );
      case "identity": return <MovingIdentitySection bot={bot} patch={derived.patch} activeState={derived.activeState} />;
      case "soul": return <SoulSection bot={bot} patch={derived.patch} />;
      case "slack": return slackUrl ? <SlackSection managementUrl={slackUrl} /> : null;
      case "skills": return <SkillsSection bot={bot} />;
      case "memory": return <MemorySection bot={bot} active onToggle={(enabled) => derived.patch({ memoryEnabled: enabled })} />;
      case "library": return <LibraryTab bot={bot} />;
      case "routines": return <RoutinesSection bot={bot} routines={derived.botRoutines} runs={runs} />;
      case "access": return <AccessSection bot={bot} derived={derived} />;
      case "model": return <ModelSection bot={bot} />;
      case "permissions": return <PermissionsSection bot={bot} derived={derived} />;
      case "voice": return <VoiceSection bot={bot} derived={derived} />;
      case "visibility": return <VisibilitySection bot={bot} />;
      case "history":
        return history.rows === null && history.error ? <p className="quiet">The history could not load. Try again in a moment.</p> : (
          <HistorySection bot={bot} rows={history.rows} refreshError={history.rows !== null && history.error} onRollback={history.requestRollback} rollingBack={history.rollingBack || !history.revision} />
        );
      case "usage": return <UsageSection bot={bot} />;
      default: return null;
    }
  })();
  const current = sections.find((s) => s.id === section) ?? sections[0]!;

  return (
    <section className="agent-settings" ref={pageRef} aria-label={`${bot.name} settings`}>
      <nav className="settings-nav" aria-label="Settings sections">
        <button className="settings-back" onClick={onClose}>‹ Conversation</button>
        {sections.map((entry) => {
          const Icon = entry.icon;
          return (
            <button key={entry.id} className={`${entry.id === section ? "on" : ""}${SECTION_SUB[entry.id] ? " has-sub" : ""}`} aria-current={entry.id === section ? "page" : undefined} title={SECTION_SUB[entry.id]} onClick={() => setSection(entry.id)}>
              <Icon size={15} aria-hidden /> <span className="settings-nav-text">{sectionLabel(entry)}{SECTION_SUB[entry.id] && <small>{SECTION_SUB[entry.id]}</small>}</span>
            </button>
          );
        })}
        {(onArchive || onDelete) && (
          <div className="settings-nav-actions" role="group" aria-label="Agent lifecycle">
            {onArchive && <button type="button" className="settings-nav-archive" onClick={onArchive}>Archive agent</button>}
            {onDelete && <button type="button" className="settings-nav-danger" onClick={onDelete}>Delete agent</button>}
          </div>
        )}
      </nav>
      <div className="settings-page">
        <h2>{sectionLabel(current)}</h2>
        <div className="settings-body" data-bot-settings-section={section}>{body}</div>
      </div>
      <HistoryRollbackDialog history={history} returnFocusRef={pageRef} />
    </section>
  );
}
