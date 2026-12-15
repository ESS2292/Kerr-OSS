import { describe, expect, it } from "vitest";
import { withProductName } from "@/lib/i18n";

describe("Kerr's name in upstream strings", () => {
  it("replaces MausBot, OpenMausBot and the openmausbot command", () => {
    expect(withProductName("OpenMausBot stores no card details")).toBe("Kerr stores no card details");
    expect(withProductName("Sent to the MausBot team")).toBe("Sent to the Kerr team");
    expect(withProductName("Someone ran openmausbot login on this computer.")).toBe("Someone ran kerr login on this computer.");
    expect(withProductName("a folder /tmp/openmausbot-verify-data")).toBe("a folder /tmp/kerr-verify-data");
  });
});
