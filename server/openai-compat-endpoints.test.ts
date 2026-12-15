import { describe, expect, it } from "vitest";
import type { InstanceConfigMap } from "./contracts.ts";
import { addEndpoint } from "./openai-compat-endpoints.ts";

describe("added OpenAI-compatible servers", () => {
  it("bills an added server per token", () => {
    const instances: InstanceConfigMap = {};
    const added = addEndpoint(instances, { displayName: "Groq", url: "https://api.groq.com/openai/v1", key: "k" });
    expect("instanceId" in added && instances[added.instanceId]!.access).toBe("api");
  });

  it("counts Z.ai's GLM Coding Plan endpoint as a subscription (Kerr: Emilio's plan, no per-token billing)", () => {
    const instances: InstanceConfigMap = {};
    const added = addEndpoint(instances, { displayName: "Z.ai (GLM Coding Plan)", url: "https://api.z.ai/api/coding/paas/v4/", key: "k", models: ["glm-5.3"] });
    expect("instanceId" in added && instances[added.instanceId]!.access).toBe("subscription");
    const general = addEndpoint(instances, { displayName: "Z.ai", url: "https://api.z.ai/api/paas/v4", key: "k" });
    expect("instanceId" in general && instances[general.instanceId]!.access).toBe("api");
  });

  it("counts Ollama, LM Studio and servers on this computer as local, never per token", () => {
    const instances: InstanceConfigMap = {};
    const ollama = addEndpoint(instances, { displayName: "Ollama", url: "http://127.0.0.1:11434/v1", key: "ollama", catalog: "ollama" });
    expect("instanceId" in ollama && instances[ollama.instanceId]!.access).toBe("custom");
    const box = addEndpoint(instances, { displayName: "Box", url: "http://localhost:8080/v1", key: "x" });
    expect("instanceId" in box && instances[box.instanceId]!.access).toBe("custom");
  });
});

