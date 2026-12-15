// Council Model: an explicit, bounded fan-out of reference models, then one
// aggregator answer. It uses existing side jobs and model gates, and writes
// only the user's question and the final answer to the thread.
import type { ProviderInstance } from "../contracts.ts";
import { runCouncil, type CouncilModel, type CouncilPreset } from "../kerr/council.ts";
import type { Store } from "../store.ts";
import type { SideJobs } from "../side-jobs.ts";
import { PASS, type RouteHandler } from "./pass.ts";

export interface KerrCouncilDeps {
  store: Pick<Store, "bot" | "taskByThread" | "appendMessage">;
  sideJobs: Pick<SideJobs, "text">;
  instance: (id: string) => ProviderInstance | null | undefined;
}

function validModel(value: unknown): value is CouncilModel {
  if (!value || typeof value !== "object") return false;
  const model = value as Partial<CouncilModel>;
  return typeof model.instanceId === "string" && model.instanceId.trim().length > 0
    && typeof model.model === "string" && model.model.trim().length > 0;
}

function validPreset(value: unknown): value is CouncilPreset {
  if (!value || typeof value !== "object") return false;
  const preset = value as Partial<CouncilPreset>;
  return typeof preset.id === "string" && typeof preset.name === "string"
    && Array.isArray(preset.references) && preset.references.length > 0 && preset.references.length <= 4
    && preset.references.every(validModel) && validModel(preset.aggregator);
}

export function createKerrCouncilRoutes(deps: KerrCouncilDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/kerr/council") return PASS;
    if (!auth.scopes.includes("admin")) return json(res, 403, { error: "Council requires the admin scope" });
    if (method !== "POST") return PASS;
    const body = (await readBody(req)) as {
      preset?: unknown;
      prompt?: unknown;
      threadId?: unknown;
      profileId?: unknown;
    } | null;
    if (!validPreset(body?.preset)) return json(res, 400, { error: "Invalid council preset" });
    const prompt = typeof body?.prompt === "string" ? body.prompt.trim() : "";
    const threadId = typeof body?.threadId === "string" ? body.threadId : "";
    const profileId = typeof body?.profileId === "string" ? body.profileId : "";
    if (!prompt || !threadId || !profileId) return json(res, 400, { error: "prompt, threadId and profileId are required" });
    const bot = deps.store.bot(profileId);
    if (!bot) return json(res, 404, { error: "Agent not found" });
    if (!deps.store.taskByThread(profileId, threadId)) return json(res, 404, { error: "Thread not found" });

    const ask = async (model: CouncilModel, text: string): Promise<string> => {
      const instance = deps.instance(model.instanceId);
      if (!instance) throw new Error(`Model unavailable: ${model.instanceId}/${model.model}`);
      const offered = instance.models?.options;
      if (offered?.length && !offered.some((option) => option.id === model.model && !option.orgBlocked && !option.needsCliUpdate)) {
        throw new Error(`Model not available on this engine: ${model.instanceId}/${model.model}`);
      }
      const job = deps.sideJobs.text("side-question", profileId, { instance });
      if (!job) throw new Error(`Model unavailable: ${model.instanceId}/${model.model}`);
      return job.generateText(text, { model: model.model, timeoutMs: 60_000, finalTextOnly: true });
    };

    try {
      const result = await runCouncil(body.preset, prompt, ask);
      if (!result.answer) return json(res, 502, { error: "The council returned no answer" });
      const userMessage = deps.store.appendMessage(threadId, { role: "user", kind: "text", text: prompt });
      const botMessage = deps.store.appendMessage(threadId, {
        role: "bot",
        kind: "text",
        text: result.answer,
        ...(result.failed ? { councilFailed: result.failed } : {}),
      });
      return json(res, 200, { messages: [userMessage, botMessage], failed: result.failed, references: result.references.length });
    } catch (error) {
      return json(res, 502, { error: error instanceof Error ? error.message : String(error) });
    }
  };
}
