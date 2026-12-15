import { orbStandIn } from "./AgentOrb";

let ready: Promise<void> | null = null;

/** Every avatar in Kerr, including those inside reused MausBot screens, is a Kerr Orb. Loaded lazily only when a
 * MausBot-backed tab (Agents, Settings, or Markdown) actually mounts — zero eager Avatar chunk work on boot. */
export function ensureOrbsReady(): Promise<void> {
  return (ready ??= import("@/components/Avatar").then((m) => m.setMascotStandIn(orbStandIn)));
}
