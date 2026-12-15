import { describe, expect, it } from "vitest";
import { LEFT_OUT, landingPage, settingsRequest } from "./app-settings-pages";

describe("Kerr settings pages", () => {
  it("leaves out MausBot Cloud account, billing and team pages", () => {
    expect(LEFT_OUT).toEqual(expect.arrayContaining(["account", "plan", "people"]));
  });
  it("lands a request on the page asked for, or the first page Kerr shows", () => {
    expect(landingPage("ai", ["overview", "ai"])).toBe("ai");
    expect(landingPage("apps", ["overview"])).toBe("apps");
    expect(landingPage("engines", ["overview"])).toBe("engines");
    expect(landingPage("plan", ["overview", "ai"])).toBe("overview");
  });
  it("turns the old settings names that reused screens still send into Kerr pages", () => {
    expect(settingsRequest("engines")).toEqual({ page: "ai", anchor: "providers" });
    expect(settingsRequest("phone")).toEqual({ page: "devices", anchor: "phones" });
    expect(settingsRequest("appearance")).toEqual({ page: "appearance" });
    expect(settingsRequest("cloudAccount")).toEqual({ page: "overview" });
  });
});
