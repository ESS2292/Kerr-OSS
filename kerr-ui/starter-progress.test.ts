import { afterEach, describe, expect, it, vi } from "vitest";
import { createAgentOn } from "./agents-api";
import { createStarterProgress, finishStarterProgress, parseStarterProgress } from "./starter-progress";

vi.mock("./client", () => ({ refresh: async () => undefined }));
afterEach(() => vi.unstubAllGlobals());

const model = { instanceId: "fixture-provider", model: "fixture-model" };

describe("starter team setup", () => {
  it("retains the first two roles when the third fails and retries only the unfinished role", async () => {
    const setup = createStarterProgress("solo-dev", model, 3);
    const saved = vi.fn();
    const attempt = vi.fn(async (id: string, slot: number) => {
      if (slot === 2) throw new Error("fixture unavailable");
      return id;
    });
    await expect(finishStarterProgress(setup, attempt, saved)).rejects.toThrow("fixture unavailable");
    const resume = parseStarterProgress(JSON.stringify(saved.mock.lastCall?.[0]));
    expect(resume?.completed).toBe(2);
    const retry = vi.fn(async (id: string) => id);
    await expect(finishStarterProgress(resume!, retry, saved)).resolves.toEqual(setup.ids);
    expect(retry.mock.calls).toEqual([[setup.ids[2], 2]]);
  });

  it("creates with the requested model and instructions in a single request", async () => {
    const id = "starter-id-1";
    const bot = { id, name: "Dev", section: "Solo developer", modelSelection: model };
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ bot }, { status: 201 }));
    vi.stubGlobal("fetch", fetcher);
    await expect(createAgentOn(id, { name: "Dev", section: bot.section, soul: "Test persona" }, model)).resolves.toBe(id);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toMatchObject({ id, modelSelection: model, settings: { soul: "Test persona" }, requireAvailableModel: true });
  });

  it("recovers a lost create response by ID and refuses an already-present agent with a changed model", async () => {
    const id = "starter-id-1";
    const input = { name: "Dev", section: "Solo developer" };
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new Error("response lost"))
      .mockResolvedValueOnce(Response.json({ bot: { id, ...input, modelSelection: model } }))
      .mockResolvedValueOnce(Response.json({ error: "Already created" }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ bot: { id, ...input, modelSelection: { ...model, model: "changed" } } }));
    vi.stubGlobal("fetch", fetcher);
    await expect(createAgentOn(id, input, model)).resolves.toBe(id);
    expect(fetcher.mock.calls[1]?.[0]).toBe(`/api/bots/${id}?messages=0`);
    await expect(createAgentOn(id, input, model)).rejects.toThrow(/check dev/i);
  });
});
