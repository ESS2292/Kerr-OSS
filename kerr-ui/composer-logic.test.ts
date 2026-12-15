import { describe, expect, it } from "vitest";
import { approvalFor, atToken, fileMatches, insertFile, parseSlash, slashMatches } from "./composer-logic";

describe("composer", () => {
  it("uses the engine's Ask permission for planning", () => {
    expect([approvalFor("ask"), approvalFor("edits"), approvalFor("plan")]).toEqual(["ask", "edits", "ask"]);
  });
  it("parses slash commands only when the message is just the command", () => {
    expect(parseSlash("/compact")).toEqual({ kind: "compact" });
    expect(parseSlash("  /MODEL ")).toEqual({ kind: "model" });
    expect(parseSlash("/nope")).toEqual({ kind: "unknown", name: "nope" });
    expect(parseSlash("please /compact this")).toBeNull();
    expect(parseSlash("/usr/bin/env")).toBeNull();
  });
  it("suggests slash commands by prefix", () => {
    expect(slashMatches("/c").map((s) => s.name)).toEqual(["compact", "clear"]);
    expect(slashMatches("hello")).toEqual([]);
  });
  it("finds the @ token under the caret", () => {
    expect(atToken("fix @src/ap", 11)).toEqual({ start: 4, query: "src/ap" });
    expect(atToken("@", 1)).toEqual({ start: 0, query: "" });
    expect(atToken("mail me@example.com", 19)).toBeNull();
    expect(atToken("fix @a.ts now", 13)).toBeNull();
  });
  it("ranks file matches", () => {
    const files = ["src/app/App.tsx", "kerr-ui/App.tsx", "server/apply.ts", "docs/readme.md", "src/map.ts"];
    expect(fileMatches(files, "app")).toEqual(["kerr-ui/App.tsx", "server/apply.ts", "src/app/App.tsx"]);
    expect(fileMatches(files, "srcmap")).toEqual(["src/map.ts"]);
    expect(fileMatches(files, "")).toHaveLength(5);
  });
  it("inserts the picked file", () => {
    expect(insertFile("fix @ap now", 4, 7, "kerr-ui/App.tsx")).toEqual({ text: "fix @kerr-ui/App.tsx  now", caret: 21 });
  });
});

import { parseBang, shellBlock, splitAttachments } from "./composer-logic";
describe("composer: ! shell and attachments", () => {
  it("reads a ! command", () => {
    expect(parseBang("!npm test")).toBe("npm test");
    expect(parseBang("  ! git status ")).toBe("git status");
    expect(parseBang("!")).toBeNull();
    expect(parseBang("hello !there")).toBeNull();
  });
  it("formats a command's result for the next message", () => {
    expect(shellBlock({ command: "npm test", code: 1, output: "1 failed\n", timedOut: false })).toBe("I ran `npm test` in the session folder (exit 1):\n```\n1 failed\n```");
    expect(shellBlock({ command: "sleep 9", code: null, output: "", timedOut: true })).toBe("I ran `sleep 9` in the session folder (stopped after the time limit):\n```\n(no output)\n```");
  });
  it("splits attachment tags out of a sent message for display", () => {
    expect(splitAttachments('Look\n\n<attached-image path="/a/1.png" name="shot.png" />\n\n<attached-file path="/a/2.pdf" name="spec &amp; notes.pdf" />')).toEqual({
      text: "Look", files: [{ kind: "image", name: "shot.png" }, { kind: "file", name: "spec & notes.pdf" }],
    });
    expect(splitAttachments("plain")).toEqual({ text: "plain", files: [] });
  });
});
