// Model ordering and signed-out section visibility rules for Kerr's model pickers.
// Note: Settings -> Manage AI reads `state.instances` directly and is intentionally untouched by these helpers.
import type { InstanceInfo } from "@/state/store";

type ModelLike = { id: string; label?: string; provider?: string };
type EngineLike = {
  instanceId?: string;
  driverKind?: string;
  access?: string;
  serverKind?: string;
  url?: string;
};

/** True when a model's id, label, or provider marks it as free (e.g. `:free`, `-free`, `(free)`, `Free`). */
export function isFreeModel(option: ModelLike): boolean {
  const text = `${option.id} ${option.label ?? ""} ${option.provider ?? ""}`;
  return /(?:^|[\s:/(_-])free(?:$|[\s:/)_-])/i.test(text);
}

/** True when a model belongs to NVIDIA (direct `nvidia/*` NIM route or NVIDIA Nemotron via another route). */
export function isNvidiaModel(option: ModelLike): boolean {
  const text = `${option.id} ${option.label ?? ""} ${option.provider ?? ""}`;
  return /^nvidia\//i.test(option.id) || /\bnvidia\b/i.test(text);
}

export function isOpenCodeEngine(instance: EngineLike | undefined): boolean {
  return instance?.driverKind === "opencodeGo" || instance?.instanceId === "opencodeGo";
}

export function isOtherOpenAiCompatEngine(instance: EngineLike | undefined): boolean {
  if (!instance) return false;
  if (instance.instanceId === "openaiCompat") return true;
  return instance.driverKind === "openai-compat" && instance.access === "api" && instance.serverKind !== "ollama";
}

/**
 * Stable priority ordering for large model catalogs (preserves original relative order inside each tier):
 * - OpenCode: all Free models first → direct NVIDIA (`nvidia/*`) → other NVIDIA models → remaining models.
 * - Other (OpenAI-compatible) · API key: all Free models first → remaining models.
 * - All other providers: untouched.
 */
export function sortProviderModels<T extends ModelLike>(
  instance: EngineLike | undefined,
  options: readonly T[],
): T[] {
  if (options.length < 2) return [...options];
  if (isOpenCodeEngine(instance)) {
    const tier = (option: T): number => {
      if (isFreeModel(option)) return 0;
      if (/^nvidia\//i.test(option.id)) return 1;
      if (isNvidiaModel(option)) return 2;
      return 3;
    };
    return options
      .map((item, index) => ({ item, index, rank: tier(item) }))
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .map((entry) => entry.item);
  }
  if (isOtherOpenAiCompatEngine(instance)) {
    const tier = (option: T): number => (isFreeModel(option) ? 0 : 1);
    return options
      .map((item, index) => ({ item, index, rank: tier(item) }))
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .map((entry) => entry.item);
  }
  return [...options];
}

/**
 * Engines hidden from the model picker while signed out (they reappear automatically once signed in).
 * ChatGPT plan (`chatgptPlan === true` or `instanceId === "chatgpt"`) is always kept visible, and
 * Manage AI never calls this filter so every engine stays available there for signing in.
 */
export function isHiddenSignedOutPickerInstance(
  instance: Pick<InstanceInfo, "instanceId" | "driverKind" | "snapshot">,
  selectedInstanceId?: string,
): boolean {
  if (selectedInstanceId && instance.instanceId === selectedInstanceId) return false;
  if (instance.snapshot.chatgptPlan === true || instance.instanceId === "chatgpt") return false;
  if (instance.snapshot.authenticated !== false) return false;
  return (
    instance.driverKind === "deepseekAgent"
    || instance.driverKind === "codex"
    || instance.driverKind === "kimiAgent"
    || instance.driverKind === "qwenAgent"
  );
}
