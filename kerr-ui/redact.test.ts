import { describe, expect, it } from "vitest";
import { redact } from "./redact";

const sample = [
  "Fixed it in C:\\Users\\emilio\\repos\\app\\src\\main.ts and /home/emilio/notes.md.",
  "Used key sk-ant-REDACTEDREDACTEDREDACTED01 and ghp_abcdefghijklmnopqrstuvwxyz0123 with Authorization: Bearer abcdefghijklmnop123456.",
  "config: api_key = 'abc123secretvalue'",
].join("\n");

describe("export redaction", () => {
  it("hides the same synthetic secrets and paths whatever the format, and counts what it replaced", () => {
    const r = redact(sample, "Fix login in C:\\Users\\emilio\\repos\\app");
    expect(r.text).not.toMatch(/emilio|sk-ant|ghp_|abcdefghijklmnop123456|abc123secretvalue/);
    expect(r.text).toContain("[local path]");
    expect(r.text).toContain("[secret]");
    expect(r.text).toContain("api_key = [secret]");
    expect(r.title).toBe("Shared result");
    expect(r.replaced.secrets).toBe(4);
    expect(r.replaced.paths).toBe(2);
  });
  it("leaves text alone when every option is off and keeps ordinary words", () => {
    const off = redact(sample, "T", { paths: false, secrets: false, neutralTitle: false });
    expect(off.text).toBe(sample);
    expect(redact("The token budget is 4k tokens.", "T").text).toBe("The token budget is 4k tokens.");
  });
});
