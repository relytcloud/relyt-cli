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

describe("browserCommand", () => {
  it("opens only http(s) URLs, without a shell", async () => {
    const { browserCommand } = await import("../src/context.js");
    expect(browserCommand("https://relyt.one/claim?code=A&b=1", "darwin")).toEqual(["open", ["https://relyt.one/claim?code=A&b=1"]]);
    expect(browserCommand("https://relyt.one/x", "linux")).toEqual(["xdg-open", ["https://relyt.one/x"]]);
    expect(browserCommand("https://relyt.one/a&calc", "win32")).toEqual([
      "rundll32",
      ["url.dll,FileProtocolHandler", "https://relyt.one/a&calc"],
    ]);
    for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "calc.exe", "", "ms-settings:"]) {
      expect(browserCommand(bad, "win32")).toBeUndefined();
    }
  });
});

describe("API URL policy", () => {
  it("refuses plain http except on loopback", async () => {
    const r = await runCli(makeCtx(), "projects", "list", "--api-url", "http://api.example.com/api/v1", "--json");
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stderr).error.code).toBe("INVALID_API_URL");
    const { isAllowedApiUrl } = await import("../src/config.js");
    expect(isAllowedApiUrl("https://relyt.one/api/v1")).toBe(true);
    expect(isAllowedApiUrl("http://127.0.0.1:8080/api/v1")).toBe(true);
    expect(isAllowedApiUrl("http://localhost/api/v1")).toBe(true);
    expect(isAllowedApiUrl("http://relyt.one/api/v1")).toBe(false);
    expect(isAllowedApiUrl("ftp://relyt.one/")).toBe(false);
  });
});

describe("secret files", () => {
  it("leave no temporary files behind", async () => {
    const { writeSecretFile } = await import("../src/fsutil.js");
    const { readdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tempDir } = await import("./helpers.js");
    const dir = join(tempDir(), "cfg");
    writeSecretFile(join(dir, "a.json"), "{}");
    writeSecretFile(join(dir, "a.json"), "{}");
    expect(readdirSync(dir)).toEqual(["a.json"]);
  });
});
