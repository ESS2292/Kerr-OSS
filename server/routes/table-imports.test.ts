import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

// The bundled server evaluates a module the table imports before the table when something else imports it first; if it
// imports the table back, the table's list is built while that module's handler is still undefined, and every request
// that reaches the table answers 500 "route is not a function".
describe("the route table", () => {
  it("imports no module that imports the table back", () => {
    const table = readFileSync(join(here, "table.ts"), "utf8");
    const modules = [...table.matchAll(/^import [^;]+ from "(\.[^"]+\.ts)";$/gm)].map((m) => resolve(here, m[1]!));
    expect(modules.length).toBeGreaterThan(5);
    const back = modules.filter((file) => /from "(\.\/|\.\.\/routes\/)table\.ts"/.test(readFileSync(file, "utf8")));
    expect(back.map((file) => file.slice(here.length + 1))).toEqual([]);
  });
});
