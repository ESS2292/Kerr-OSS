import { describe, expect, it } from "vitest";
import { agentHue, defaultGroupBy, groupAgents, labOf } from "./agent-groups";

const dept = (s: string) => s || "General";

describe("agent groups", () => {
  it("sorts models into labs", () => {
    expect(labOf({ name: "Claude", model: "claude-opus-5-5" })).toBe("Frontier");
    expect(labOf({ name: "Zen", model: "deepseek-v4.1-flash" })).toBe("Open models");
    expect(labOf({ name: "Local", model: "ollama::qwen2.5-coder:7b" })).toBe("Local");
    expect(labOf({ name: "Amazon", model: "amazon-ergo" })).toBe("Open models");
  });

  it("gives agents on different families different colours", () => {
    expect(agentHue({ name: "Claude", model: "claude-opus-5-5" }).h).not.toBe(agentHue({ name: "Google", model: "gemini-4-neon" }).h);
    expect(agentHue({ name: "X", model: "unknown-model" })).toEqual(agentHue({ name: "X", model: "unknown-model" }));
  });

  it("groups by lab in a fixed order and drops empty labs", () => {
    const groups = groupAgents([
      { name: "Local", model: "ollama::qwen" }, { name: "Claude", model: "claude-opus-5-5" },
    ], "lab", dept);
    expect(groups.map((g) => g.name)).toEqual(["Frontier", "Local"]);
  });

  it("uses departments once the team is split into more than one", () => {
    expect(defaultGroupBy([{ section: "" }, { section: "" }], dept)).toBe("lab");
    expect(defaultGroupBy([{ section: "" }, { section: "Growth" }], dept)).toBe("department");
  });
});
