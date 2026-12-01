import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { makeCtx, runCli } from "./helpers.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };

describe("cli basics", () => {
  it("prints the version", async () => {
    const r = await runCli(makeCtx(), "--version");
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe(pkg.version);
  });

  it("prints help", async () => {
    const r = await runCli(makeCtx(), "--help");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("Usage: relyt <command>");
  });

  it("exits 2 on unknown commands and options", async () => {
    expect((await runCli(makeCtx(), "nope")).code).toBe(2);
    const r = await runCli(makeCtx(), "--bogus");
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("Error:");
  });

  it("reports usage errors as JSON with --json", async () => {
    const r = await runCli(makeCtx(), "nope", "--json");
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stderr)).toEqual({ error: expect.objectContaining({ code: "USAGE" }) });
  });

  it("the built binary has a shebang and runs", () => {
    const built = readFileSync(new URL("../dist/cli.js", import.meta.url), "utf8");
    expect(built.startsWith("#!/usr/bin/env node\n")).toBe(true);
    const out = execFileSync(process.execPath, [new URL("../dist/cli.js", import.meta.url).pathname, "--version"], {
      encoding: "utf8",
    });
    expect(out.trim()).toBe(pkg.version);
  });
});
