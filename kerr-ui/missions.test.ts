import { beforeEach, describe, expect, it } from "vitest";
import { dismissMission, loadMissions, recordMission, resetMissionsForTests, subscribeMissions } from "./missions";

describe("missions store", () => {
  beforeEach(() => {
    resetMissionsForTests();
  });

  it("records, notifies subscribers, and dismisses grouped missions", () => {
    const seen: number[] = [];
    const off = subscribeMissions((list) => seen.push(list.length));
    const m = recordMission({
      title: "Ship billing v2",
      tracks: [
        { profileId: "a", threadId: "t1", title: "API", to: "code" },
        { profileId: "b", threadId: "t2", title: "UI", to: "code" },
      ],
      now: 1_000,
    });
    expect(loadMissions()).toHaveLength(1);
    expect(loadMissions()[0]?.title).toBe("Ship billing v2");
    expect(seen).toEqual([0, 1]);
    dismissMission(m.id);
    expect(loadMissions()).toHaveLength(0);
    expect(seen).toEqual([0, 1, 0]);
    off();
  });
});
