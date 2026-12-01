#!/usr/bin/env node
// Public-repository hygiene scan.
//
// Usage:
//   node scripts/public-scan.mjs          scan every git-tracked (and untracked, not ignored) file
//   node scripts/public-scan.mjs <dir>    scan every file under <dir> (skips node_modules, .git, dist)
//
// Built-in rules are generic: CJK text, private IPv4 addresses and credential-shaped strings.
// Organization-specific names can be added without committing them: point
// PUBLIC_SCAN_EXTRA_PATTERNS_FILE at a local, untracked file with one regular expression per line
// (blank lines and lines starting with # are ignored). Exit code 1 lists each finding as
// file:line: rule: excerpt.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const RULES = [
  { id: "cjk", re: /[\u3000-\u9fff\uff00-\uffef\uac00-\ud7af]/ },
  {
    id: "private-ipv4",
    re: /(?<![\d.])(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}(?![\d.]*\d)/,
  },
  {
    id: "credential",
    re: /-----BEGIN [A-Z ]*PRIVATE KEY|\bnpm_[A-Za-z0-9]{30,}|\bghp_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\brk_[A-Za-z0-9]{20,}|\brla_[A-Za-z0-9]{10,}|\brlt_[A-Za-z0-9]{10,}/,
  },
];

// Explicit, minimal allowlist: { file, rule } pairs (file relative to the scan root, POSIX separators).
export const ALLOWLIST = [];

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "coverage"]);

/** Rules from the file named by PUBLIC_SCAN_EXTRA_PATTERNS_FILE (none when unset). */
export function extraRules(env = process.env) {
  const path = env.PUBLIC_SCAN_EXTRA_PATTERNS_FILE;
  if (!path) return [];
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((source, i) => ({ id: `extra-${i + 1}`, re: new RegExp(source) }));
}

/** Scan one file's text. Returns [{ file, line, rule, excerpt }]. */
export function scanText(file, text, rules = RULES) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of rules) {
      if (ALLOWLIST.some((a) => a.file === file && a.rule === rule.id)) continue;
      const m = rule.re.exec(line);
      if (m) findings.push({ file, line: i + 1, rule: rule.id, excerpt: m[0] });
    }
  }
  return findings;
}

function walk(dir, root, out) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, root, out);
    else if (st.isFile()) out.push(relative(root, p).split(sep).join("/"));
  }
  return out;
}

function listFiles(root, useGit) {
  if (useGit) {
    const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      cwd: root,
      encoding: "utf8",
    });
    return out.split("\0").filter(Boolean);
  }
  return walk(root, root, []);
}

/** Scan a directory (or the git work tree when useGit). Returns all findings. */
export function scanTree(root, useGit, rules = [...RULES, ...extraRules()]) {
  const findings = [];
  for (const file of listFiles(root, useGit)) {
    let buf;
    try {
      buf = readFileSync(join(root, file));
    } catch {
      continue; // deleted but still listed
    }
    if (buf.includes(0)) continue; // binary
    findings.push(...scanText(file, buf.toString("utf8"), rules));
  }
  return findings;
}

function main(argv) {
  const dir = argv[0];
  const root = resolve(dir ?? ".");
  const findings = scanTree(root, dir === undefined);
  if (findings.length === 0) {
    console.log("public-scan: ok");
    return 0;
  }
  for (const f of findings) console.error(`${f.file}:${f.line}: ${f.rule}: ${JSON.stringify(f.excerpt)}`);
  console.error(`public-scan: ${findings.length} finding(s)`);
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
