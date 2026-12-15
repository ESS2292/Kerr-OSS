// server/index.ts runs this right after the auth gate, so every handler here is already authenticated.
import { announcementRoutes } from "./announcements.ts";
import { cloudSyncRoutes } from "./cloud-sync.ts";
import { kerrChangeRoutes } from "./kerr-changes.ts";
import { kerrOrgRoutes } from "./kerr-org.ts";
import { kerrProjectRoutes } from "./kerr-projects.ts";
import { kerrTerminalRoutes } from "./kerr-terminal.ts";
import { kerrOpenCodeRoutes } from "./kerr-opencode.ts";
import { kerrGitRoutes } from "./kerr-git.ts";
import { kerrCrewRoutes } from "./kerr-crews.ts";
import { kerrChatsRoutes } from "./kerr-chats.ts";
import { kerrFilesRoutes } from "./kerr-files.ts";
import { kerrOpsRoutes } from "./kerr-ops.ts";
import { kerrInsightRoutes } from "./kerr-insight.ts";
import { kerrUsageRoutes } from "./kerr-usage.ts";
import { kerrDirectRoutes } from "./kerr-direct.ts";
import { kerrSignalRoutes } from "./kerr-signals.ts";
import { kerrHandoffRoutes } from "./kerr-handoffs.ts";
import { kerrPilotRoutes } from "./kerr-pilot.ts";
import { licenseRoutes } from "./license.ts";
import { ownMcpHttpRoutes } from "./own-mcp-http.ts";
import { dispatchRoutes, PASS, type RouteContext, type RouteHandler } from "./pass.ts";
import { webPanelRoutes } from "./web-panels.ts";
import { placeProxyRoutes } from "../places/place-proxy.ts";

export { dispatchRoutes, PASS, type RouteContext, type RouteHandler };

/** Modules with no wiring from index.ts are listed here; index.ts pushes the rest. */
export const ROUTES: RouteHandler[] = [placeProxyRoutes, cloudSyncRoutes, ownMcpHttpRoutes, webPanelRoutes, announcementRoutes, licenseRoutes, kerrChangeRoutes, kerrOrgRoutes, kerrProjectRoutes, kerrTerminalRoutes, kerrGitRoutes, kerrCrewRoutes, kerrOpenCodeRoutes, kerrChatsRoutes, kerrFilesRoutes, kerrOpsRoutes, kerrInsightRoutes, kerrUsageRoutes, kerrDirectRoutes, kerrSignalRoutes, kerrHandoffRoutes, kerrPilotRoutes];
