import { meteredRefusal, type KerrEngines } from "./engines.ts";
import type { Billing } from "./settings.ts";

type Selection = { instanceId: string; model: string } | undefined;

/** Why a routine run may not start under Kerr's billing policy, or null. The routine's own model wins over its agent's. */
export function routineBillingRefusal(engines: KerrEngines | null, billing: Billing, agent: Selection, routine?: Selection): string | null {
  const pick = routine ?? agent;
  if (!engines || !pick) return null;
  const why = meteredRefusal(engines, { instanceId: pick.instanceId, model: pick.model, engine: pick.instanceId }, billing);
  return why ? `Held by Kerr's subscription-only billing: ${why}` : null;
}
