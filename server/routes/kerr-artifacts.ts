import type { BotLibrary } from "../../shared/bot-library.ts";
import type { VisibleSet } from "../bot-visibility.ts";
import type { PublishedPageRecord } from "../pages/store.ts";
import type { RequestAuth } from "../request-auth.ts";
import { artifactItems, type ArtifactItem, type ArtifactKind } from "../artifacts.ts";
import { collectBotLibrary, messageRows, type BotLibraryRows } from "../bot-library.ts";
import { PASS, type RouteHandler } from "./table.ts";

export const KERR_ARTIFACTS_PATH = "/api/kerr/artifacts";

export interface KerrArtifactDeps {
  bots(): ReadonlyArray<{ id: string; threadId: string; tasks?: ReadonlyArray<{ threadId: string }> }>;
  /** The same filter the GET /api/bots listing applies to this caller. */
  visibleFor(auth: RequestAuth): Pick<VisibleSet, "bot" | "thread">;
  pages(): readonly PublishedPageRecord[];
  rows?: BotLibraryRows;
}

const TYPE = new Set<ArtifactKind>(["image", "file", "link"]);

/** GET /api/kerr/artifacts: a cross-session gallery of outputs from conversations this caller can read. */
export function createKerrArtifactRoutes(deps: KerrArtifactDeps): RouteHandler {
  return async ({ path, method, auth, url, json, res }) => {
    if (path !== KERR_ARTIFACTS_PATH) return PASS;
    if (method !== "GET") return json(res, 405, { error: "Use GET." });
    const visible = deps.visibleFor(auth);
    const rows = deps.rows ?? messageRows;
    const botFilter = url.searchParams.get("botId")?.trim() || null;
    const type = url.searchParams.get("type")?.trim() ?? "";
    const query = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const items: ArtifactItem[] = [];
    for (const bot of deps.bots()) {
      if (botFilter && bot.id !== botFilter) continue;
      if (!visible.bot(bot.id)) continue;
      const threadIds = [...new Set([bot.threadId, ...(bot.tasks ?? []).map((task) => task.threadId)])]
        .filter((threadId) => visible.thread(threadId));
      if (!threadIds.length) continue;
      const library: BotLibrary = collectBotLibrary({ botId: bot.id, threadIds, pages: deps.pages(), rows });
      const webReplies = rows.fileReplies(threadIds, 600).map((row) => ({
        threadId: row.threadId,
        messageId: row.messageId,
        at: row.at,
        text: row.text,
        attachments: row.attachments,
      }));
      items.push(...artifactItems({ botId: bot.id, library, webReplies }));
    }
    const filtered = items
      .filter((item) => !TYPE.has(type as ArtifactKind) || item.kind === type)
      .filter((item) => !query || `${item.title} ${item.path ?? ""} ${item.url ?? ""}`.toLowerCase().includes(query))
      .sort((a, b) => Number(Boolean(a.reference)) - Number(Boolean(b.reference)) || b.at - a.at)
      .slice(0, 500);
    return json(res, 200, { items: filtered });
  };
}
