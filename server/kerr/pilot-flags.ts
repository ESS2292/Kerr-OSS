// Delivery safeguard (S3): new optional pilot workflows default to OFF.
// Explicit saved choices are preserved across restarts; turning off a pilot rejects new mutations with HTTP 403
// while keeping read-only history, interruption, cancellation, rollback, and core safeguards active.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeFileAtomic } from "../atomic.ts";

export type PilotFeatureKey =
  | "aaSelfCheck"
  | "costAttribution"
  | "researchBoundaries"
  | "selectiveClaimRefresh"
  | "hostContextRestore"
  | "explicitRuleRetirement"
  | "conditionalGuidance"
  | "preDispatchManifest"
  | "policyLimitsExplain"
  | "windowsCapture"
  | "debugFixtures"
  | "selectiveReviewUndo"
  | "specialistDelegation"
  | "quietRoutines"
  | "fieldGuideRefresh"
  | "workspaceLayouts"
  | "desktopControlGuard"
  | "offlineLearningTrials";

export type PilotFlags = Record<PilotFeatureKey, boolean>;

/** All new optional pilot workflows start disabled until explicitly enabled by the owner. */
export const DEFAULT_PILOT_FLAGS: PilotFlags = {
  aaSelfCheck: false,
  costAttribution: false,
  researchBoundaries: false,
  selectiveClaimRefresh: false,
  hostContextRestore: false,
  explicitRuleRetirement: false,
  conditionalGuidance: false,
  preDispatchManifest: false,
  policyLimitsExplain: false,
  windowsCapture: false,
  debugFixtures: false,
  selectiveReviewUndo: false,
  specialistDelegation: false,
  quietRoutines: false,
  fieldGuideRefresh: false,
  workspaceLayouts: false,
  desktopControlGuard: false,
  offlineLearningTrials: false,
};

const flagsFile = (dataDir: string) => join(dataDir, "kerr", "pilot-flags.json");

export function readPilotFlags(dataDir: string): PilotFlags {
  try {
    const parsed = JSON.parse(readFileSync(flagsFile(dataDir), "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ...DEFAULT_PILOT_FLAGS };
    const out = { ...DEFAULT_PILOT_FLAGS };
    for (const key of Object.keys(DEFAULT_PILOT_FLAGS) as PilotFeatureKey[]) {
      if (typeof (parsed as Record<string, unknown>)[key] === "boolean") {
        out[key] = (parsed as Record<string, unknown>)[key] as boolean;
      }
    }
    return out;
  } catch {
    return { ...DEFAULT_PILOT_FLAGS };
  }
}

export function isPilotFlagEnabled(dataDir: string, key: PilotFeatureKey): boolean {
  return readPilotFlags(dataDir)[key] === true;
}

export function updatePilotFlags(dataDir: string, patch: Record<string, unknown>): PilotFlags {
  const current = readPilotFlags(dataDir);
  for (const key of Object.keys(DEFAULT_PILOT_FLAGS) as PilotFeatureKey[]) {
    if (typeof patch[key] === "boolean") current[key] = patch[key] as boolean;
  }
  const path = flagsFile(dataDir);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, `${JSON.stringify(current, null, 2)}\n`, { mode: 0o600 });
  return current;
}

/**
 * Maps a pilot HTTP route (section + action) to the feature flag that gates new mutations.
 * Returns `null` when the action is read-only history, interruption, cancellation, rollback, or a core safeguard
 * that MUST stay active regardless of pilot switches.
 */
export function requiredPilotFlagForAction(section: string, action: string): PilotFeatureKey | null {
  if (section === "context") {
    if (action === "compress") return "hostContextRestore";
    if (action === "replace-decision" || action === "ack-decision") return "explicitRuleRetirement";
    if (action === "conflicts") return null; // read-only safeguard
    if (action === "guidance") return "conditionalGuidance";
    if (action === "manifest") return "preDispatchManifest";
    if (action === "policy-limits") return "policyLimitsExplain";
    return null;
  }
  if (section === "capture") {
    if (action === "cancel-capture" || action === "share-status" || action === "unregister-share") return null;
    return "windowsCapture";
  }
  if (section === "debug") {
    return "debugFixtures";
  }
  if (section === "review") {
    if (action === "preview-undo" || action === "apply-undo" || action === "recall-or-correct") return null;
    return "selectiveReviewUndo";
  }
  if (section === "delegation") {
    if (action === "set-connection") return null;
    return "specialistDelegation";
  }
  if (section === "routines") {
    if (action === "sync-field-guide") return "fieldGuideRefresh";
    return "quietRoutines";
  }
  if (section === "workspace") {
    // Core pause and input-blocking safeguards MUST remain active even when the pilot is off.
    if (action === "interrupt-desktop-control" || action === "authorize-desktop-input") return null;
    if (action === "start-desktop-control") return "desktopControlGuard";
    return "workspaceLayouts";
  }
  if (section === "trials") {
    if (action === "rollback" || action === "test-rollback") return null;
    return "offlineLearningTrials";
  }
  return null;
}
