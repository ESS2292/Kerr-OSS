import { describe, expect, it } from "vitest";
import { turnoutLine, turnoutRows } from "./chats-view";
import type { Question } from "./chats-client";

const name = (key: string) => key.split("::")[1] ?? key;

describe("how the room voted", () => {
  it("names each seat's part, including timed-out, abstaining and same-family votes", () => {
    const q: Pick<Question, "votes" | "posts" | "out" | "outcome"> = {
      posts: [
        { id: "1", at: 0, memberKey: "a::opus", step: "final", text: "x" },
        { id: "2", at: 0, memberKey: "b::sonnet", step: "final", text: "y" },
        { id: "3", at: 0, memberKey: "c::gpt", step: "final", text: "z" },
      ],
      votes: [
        { voter: "b::sonnet", label: "A", why: "", for: "c::gpt" },
        { voter: "a::opus", label: "A", why: "", for: "c::gpt" },
        { voter: "c::gpt", label: null, why: "timed out", failed: true },
        { voter: "d::grok", label: null, why: "none convinced me" },
      ],
      out: ["e::qwen"],
      outcome: { kind: "no-quorum", memberKeys: ["c::gpt"], votes: 1, families: 5, counted: 1, quorum: 3, sameFamily: ["a::opus"] },
    };
    expect(turnoutRows(q, name).map((r) => [r.key, r.status])).toEqual([
      ["a::opus", "same-family"], ["b::sonnet", "voted-other"], ["c::gpt", "failed"], ["d::grok", "abstained"], ["e::qwen", "no-vote"],
    ]);
    expect(turnoutLine(q.outcome as { families: number; counted: number; quorum: number })).toBe("1 of 5 model families voted · 3 needed");
  });
});
