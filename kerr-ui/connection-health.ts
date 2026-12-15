import { aiReadiness } from "../shared/ai-readiness";

export type ConnectionHealthStatus = "ready" | "needs-attention" | "unknown" | "stale";
export type ConnectionCapability = "Models" | "Integrations";
export type ConnectionRepair = "ai" | "apps" | "github";
export interface ConnectionHealthRow {
  id: string;
  label: string;
  capability: ConnectionCapability;
  scope: string;
  source: string;
  status: Exclude<ConnectionHealthStatus, "stale">;
  checkedAt?: number;
  repair: ConnectionRepair;
}

export const CONNECTION_HEALTH_TTL = 24 * 60 * 60 * 1000;

export function connectionStatus(status: ConnectionHealthRow["status"], checkedAt: number | undefined, now: number, unavailable = false): ConnectionHealthStatus {
  if (status === "unknown" || !checkedAt || !Number.isFinite(checkedAt) || checkedAt > now) return "unknown";
  return unavailable || now - checkedAt >= CONNECTION_HEALTH_TTL ? "stale" : status;
}

type SourceStatus = Parameters<typeof aiReadiness>[0];
type Instance = SourceStatus & { instanceId: string; displayName?: string; enabled?: boolean; access?: string; serverKind?: string };
type Service = { connected?: boolean; pending?: boolean; label?: string };
type AppInventory = { configured?: boolean; inventoryComplete?: boolean; credentialStore?: string; services?: Record<string, Service> };

export function modelRows({ instances }: { instances?: readonly Instance[] }, checkedAt: number): ConnectionHealthRow[] {
  if (!Array.isArray(instances)) throw new Error("Model status unavailable");
  return instances.filter((instance: Instance) => typeof instance?.instanceId === "string").map((instance: Instance) => {
    const readiness = aiReadiness(instance);
    const local = instance.serverKind === "ollama" || instance.serverKind === "lmstudio";
    const canConfirm = instance.snapshot?.authenticated === true || local;
    const status = instance.enabled === false || ["install", "sign-in", "unavailable"].includes(readiness) ? "needs-attention"
      : readiness === "ready" && canConfirm ? "ready" : "unknown";
    return {
      id: "model:" + instance.instanceId, label: instance.displayName || instance.instanceId, capability: "Models",
      scope: local ? "On this computer" : instance.access === "subscription" ? "Subscription"
        : instance.access === "api" ? "API key" : "Provider account",
      source: "Model settings", status, checkedAt, repair: "ai",
    };
  });
}

export function integrationRows(inventory: AppInventory, checkedAt: number): ConnectionHealthRow[] {
  if (typeof inventory.configured !== "boolean" || !inventory.services || typeof inventory.services !== "object") {
    throw new Error("App inventory unavailable");
  }
  const inventoryAvailable = inventory.configured && inventory.credentialStore !== "unavailable";
  const rows: ConnectionHealthRow[] = Object.entries(inventory.services).map(([id, service]) => {
    const label = service?.label || id.replace(/[-_]+/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
    const status = !inventoryAvailable ? "unknown" : service?.connected ? "ready"
      : service?.pending || (service?.connected === false && inventory.inventoryComplete === true) ? "needs-attention" : "unknown";
    return { id: "app:" + id, label, capability: "Integrations", scope: "Connected apps", source: "Apps inventory", status, checkedAt, repair: "apps" };
  });
  if (rows.length) return rows;
  return [{
    id: "apps", label: "Connected apps", capability: "Integrations", scope: "This workspace", source: "Apps inventory",
    status: inventoryAvailable && inventory.inventoryComplete === true ? "needs-attention" : "unknown", checkedAt, repair: "apps",
  }];
}
