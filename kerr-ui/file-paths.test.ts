import { describe, expect, it } from "vitest";
import { toolFilePath } from "./file-paths";

describe("the file a tool call touched", () => {
  it("reads common input keys and makes the path relative to the session folder", () => {
    expect(toolFilePath(JSON.stringify({ file_path: "/repo/src/a.ts" }), "/repo")).toBe("src/a.ts");
    expect(toolFilePath(JSON.stringify({ filePath: "C:\\Users\\e\\repo\\src\\b.ts" }), "C:\\Users\\e\\repo")).toBe("src/b.ts");
    expect(toolFilePath(JSON.stringify({ filePath: "c:\\users\\e\\REPO\\x.ts" }), "C:\\Users\\e\\repo")).toBe("x.ts");
    expect(toolFilePath(JSON.stringify({ path: "./README.md" }), "/repo")).toBe("README.md");
  });
  it("gives nothing for paths outside the folder, commands, or no folder", () => {
    expect(toolFilePath(JSON.stringify({ file_path: "/etc/passwd" }), "/repo")).toBeNull();
    expect(toolFilePath(JSON.stringify({ file_path: "/repo-other/a.ts" }), "/repo")).toBeNull();
    expect(toolFilePath(JSON.stringify({ path: "../up.ts" }), "/repo")).toBeNull();
    expect(toolFilePath(JSON.stringify({ command: "ls" }), "/repo")).toBeNull();
    expect(toolFilePath("not json", "/repo")).toBeNull();
    expect(toolFilePath(JSON.stringify({ file_path: "/repo/a.ts" }), null)).toBeNull();
  });
});
