import { describe, expect, it } from "vitest";
import { aiReadiness } from "./ai-readiness";

describe("AI readiness", () => {
  it("counts only usable connections as ready, even when the installed runtime reports availability", () => {
    const status = [
      { snapshot: { state: "available" } },
      { snapshot: { state: "available", authenticated: false } },
      { snapshot: { state: "available", unverified: true } },
      { snapshot: { state: "unavailable", missing: true } },
      { snapshot: { state: "available" }, policy: { reason: "Restricted" } },
    ].map(aiReadiness);
    expect(status).toEqual(["ready", "sign-in", "checking", "install", "unavailable"]);
  });
});
