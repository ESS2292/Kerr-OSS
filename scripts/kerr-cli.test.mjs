import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { parseKerrCliArgs, readKerrVersion } from "./kerr-cli.mjs";

const CLI_PATH = resolve(import.meta.dirname, "kerr-cli.mjs");

describe("kerr standalone CLI", () => {
  it("parses default command and flags cleanly", () => {
    const parsed = parseKerrCliArgs([]);
    assert.equal(parsed.command, "start");
    assert.equal(parsed.flags.open, true);
    assert.equal(typeof parsed.flags.port, "number");
    assert.ok(parsed.flags.port > 0 && parsed.flags.port <= 65535);
  });

  it("parses subcommands, --port, --no-open, --json, and --url", () => {
    const parsed = parseKerrCliArgs(["serve", "--port", "9090", "--no-open", "--json", "--url", "http://127.0.0.1:9090"]);
    assert.equal(parsed.command, "serve");
    assert.equal(parsed.flags.port, 9090);
    assert.equal(parsed.flags.open, false);
    assert.equal(parsed.flags.json, true);
    assert.equal(parsed.flags.url, "http://127.0.0.1:9090");
  });

  it("returns command=error on out-of-range or invalid ports", () => {
    const bad1 = parseKerrCliArgs(["start", "--port", "99999"]);
    assert.equal(bad1.command, "error");
    assert.match(bad1.error ?? "", /Invalid --port/);

    const bad2 = parseKerrCliArgs(["start", "--port", "abc"]);
    assert.equal(bad2.command, "error");
    assert.match(bad2.error ?? "", /Invalid --port/);
  });

  it("prints version and help cleanly when executed", () => {
    const version = readKerrVersion();
    assert.match(version, /^\d+\.\d+\.\d+/);

    const verOut = execFileSync(process.execPath, [CLI_PATH, "--version"], { encoding: "utf8" }).trim();
    assert.equal(verOut, `kerr ${version}`);

    const helpOut = execFileSync(process.execPath, [CLI_PATH, "--help"], { encoding: "utf8" });
    assert.match(helpOut, /Usage:\s+/);
    assert.match(helpOut, /kerr doctor/);
  });
});
