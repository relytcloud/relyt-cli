import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "./helpers.js";

// Fixtures are assembled at runtime so that this file itself passes the scan.
const j = (...parts: string[]) => parts.join("");
const BAD: Record<string, string> = {
  cjk: `title: ${String.fromCodePoint(0x4e2d, 0x6587)}`,
  "cjk-hangul": `x ${String.fromCodePoint(0xac00)}`,
  "cjk-fullwidth": `x ${String.fromCodePoint(0xff01)}`,
  ip10: `host = ${["10", "2", "3", "4"].join(".")}`,
  ip172: `host = ${["172", "20", "0", "1"].join(".")}`,
  ip192: `host = ${["192", "168", "1", "9"].join(".")}`,
  key1: j("rk", "_", "a".repeat(24)),
  key2: j("rla", "_", "b".repeat(12)),
  key3: j("rlt", "_", "c".repeat(12)),
  key4: j("-----BEGIN ", "RSA PRIVATE", " KEY-----"),
  key5: j("npm", "_", "d".repeat(36)),
  key6: j("ghp", "_", "e".repeat(36)),
  key7: j("github", "_pat_", "f".repeat(30)),
};
const GOOD = [
  "Node 20, 22 and 24; version 10.18.1",
  "https://relyt.one/api/v1 and https://mcp.relyt.one/mcp",
  "connect to 127.0.0.1 or localhost",
  "rla_... and rlt_... are prefixes",
  "ES2022 and UTF-8 and SHA-256",
  "relyt env pull --file .env.local",
  "db.corp.example.internal and ACME-M1 are fine without extra patterns",
];

const script = fileURLToPath(new URL("../scripts/public-scan.mjs", import.meta.url));

function scan(dir: string, env: Record<string, string> = {}) {
  const base = { ...process.env };
  delete base.PUBLIC_SCAN_EXTRA_PATTERNS_FILE;
  return spawnSync(process.execPath, [script, dir], { encoding: "utf8", env: { ...base, ...env } });
}

function fixture(text: string): string {
  const dir = tempDir();
  mkdirSync(join(dir, "sub"));
  writeFileSync(join(dir, "sub", "f.txt"), `line one\n${text}\n`);
  return dir;
}

describe("public-scan", () => {
  it("passes clean text", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "ok.md"), GOOD.join("\n") + "\n");
    const r = scan(dir);
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });

  for (const [name, text] of Object.entries(BAD)) {
    it(`flags ${name}`, () => {
      const r = scan(fixture(text));
      expect(r.status).toBe(1);
      expect(r.stderr).toContain("sub/f.txt:2:");
    });
  }

  it("applies extra patterns from PUBLIC_SCAN_EXTRA_PATTERNS_FILE", () => {
    const patterns = join(tempDir(), "patterns.txt");
    writeFileSync(patterns, "# made-up examples\n\n\\.example\\.internal\\b\n\\bACME-M\\d+\\b\n");
    const env = { PUBLIC_SCAN_EXTRA_PATTERNS_FILE: patterns };
    let r = scan(fixture("see db.corp.example.internal"), env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("sub/f.txt:2: extra-1:");
    r = scan(fixture("tracked as ACME-M1"), env);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("extra-2");
    expect(scan(fixture("nothing to see"), env).status).toBe(0);
  });

  it("skips node_modules and binary files", () => {
    const dir = tempDir();
    mkdirSync(join(dir, "node_modules"));
    writeFileSync(join(dir, "node_modules", "x.js"), BAD.cjk as string);
    writeFileSync(join(dir, "bin.dat"), Buffer.concat([Buffer.from([0]), Buffer.from(BAD.cjk as string)]));
    expect(scan(dir).status).toBe(0);
  });

  it("passes on this repository", () => {
    const base = { ...process.env };
    delete base.PUBLIC_SCAN_EXTRA_PATTERNS_FILE;
    const r = spawnSync(process.execPath, [script], {
      encoding: "utf8",
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: base,
    });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
  });
});
