// Minimal TOML editing for one table (for example `[mcp_servers.relyt]`) in a file we do not otherwise
// parse: everything outside that table is kept byte for byte.

export function tomlString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const c = ch.codePointAt(0) as number;
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\t") out += "\\t";
    else if (ch === "\r") out += "\\r";
    else if (c < 0x20 || c === 0x7f) out += `\\u${c.toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return out + '"';
}

const BARE_KEY = /^[A-Za-z0-9_-]+$/;

function keyPart(k: string): string {
  return BARE_KEY.test(k) ? k : tomlString(k);
}

/** Split a dotted key (`a."b.c".d`) into its parts. Returns undefined when it cannot be read. */
export function splitDottedKey(text: string): string[] | undefined {
  const parts: string[] = [];
  let i = 0;
  const s = text.trim();
  while (i < s.length) {
    while (s[i] === " " || s[i] === "\t") i++;
    let part = "";
    if (s[i] === '"' || s[i] === "'") {
      const q = s[i] as string;
      const end = s.indexOf(q, i + 1);
      if (end < 0) return undefined;
      part = s.slice(i + 1, end);
      if (q === '"') part = part.replace(/\\(["\\])/g, "$1");
      i = end + 1;
    } else {
      const m = /^[A-Za-z0-9_-]+/.exec(s.slice(i));
      if (!m) return undefined;
      part = m[0];
      i += part.length;
    }
    parts.push(part);
    while (s[i] === " " || s[i] === "\t") i++;
    if (i < s.length) {
      if (s[i] !== ".") return undefined;
      i++;
    }
  }
  return parts.length ? parts : undefined;
}

interface Header {
  line: number;
  path: string[] | undefined;
  array: boolean;
}

function headers(lines: string[]): Header[] {
  const out: Header[] = [];
  lines.forEach((line, i) => {
    const m = /^\s*(\[\[?)\s*(.+?)\s*\]\]?\s*(?:#.*)?$/.exec(line);
    if (m) out.push({ line: i, path: splitDottedKey(m[2] as string), array: m[1] === "[[" });
  });
  return out;
}

const startsWith = (path: string[] | undefined, prefix: string[]) =>
  !!path && path.length >= prefix.length && prefix.every((p, i) => path[i] === p);
const same = (a: string[] | undefined, b: string[]) => !!a && a.length === b.length && startsWith(a, b);

/** Whether the table is defined in a form we do not rewrite (dotted keys or an inline table). */
function definedElsewhere(lines: string[], hs: Header[], table: string[]): boolean {
  // Root section: `mcp_servers.relyt.url = ...` or `mcp_servers = { relyt = ... }`.
  // Parent sections: `[mcp_servers]` then `relyt.url = ...` or `relyt = { ... }`.
  const sections: Array<{ path: string[]; from: number; to: number }> = [
    { path: [], from: 0, to: hs[0]?.line ?? lines.length },
  ];
  hs.forEach((h, idx) => {
    if (h.path && !h.array) sections.push({ path: h.path, from: h.line + 1, to: hs[idx + 1]?.line ?? lines.length });
  });
  for (const sec of sections) {
    if (!startsWith(table, sec.path) || sec.path.length >= table.length) continue;
    const rest = table.slice(sec.path.length);
    for (let i = sec.from; i < sec.to; i++) {
      const m = /^\s*([^=#]+?)\s*=/.exec(lines[i] as string);
      const key = m ? splitDottedKey(m[1] as string) : undefined;
      if (!key) continue;
      if (startsWith(key, rest) || startsWith(rest, key)) return true;
    }
  }
  return false;
}

export type UpsertStatus = "added" | "updated" | "unchanged" | "kept" | "conflict";

const meaningful = (lines: string[]) => lines.map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));

/**
 * Add or replace `[table]` with the given string values.
 * - absent: appended ("added")
 * - present and identical: "unchanged"
 * - present and different: replaced when `force` ("updated"), else left alone ("kept")
 * - defined with dotted keys or an inline table: never touched ("conflict")
 */
export function upsertTable(
  text: string,
  table: string[],
  values: Array<[string, string]>,
  force: boolean,
): { text: string; status: UpsertStatus } {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text === "" ? [] : text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  const block = [`[${table.map(keyPart).join(".")}]`, ...values.map(([k, v]) => `${keyPart(k)} = ${tomlString(v)}`)];
  const hs = headers(lines);
  const idx = hs.findIndex((h) => !h.array && same(h.path, table));
  if (idx < 0) {
    if (definedElsewhere(lines, hs, table)) return { text, status: "conflict" };
    const out = [...lines];
    if (out.length && (out[out.length - 1] as string).trim() !== "") out.push("");
    out.push(...block);
    return { text: out.join(eol) + eol, status: "added" };
  }
  // The table runs until the next header that is not one of its sub-tables.
  const start = (hs[idx] as Header).line;
  let next = idx + 1;
  while (next < hs.length && startsWith(hs[next]?.path, table)) next++;
  let end = hs[next]?.line ?? lines.length;
  // Leave blank lines and comments that precede the next table with that table.
  while (end > start + 1 && meaningful([lines[end - 1] as string]).length === 0) end--;
  const current = lines.slice(start, end);
  // The header already matched by key path; compare the key/value lines.
  if (JSON.stringify(meaningful(current.slice(1))) === JSON.stringify(block.slice(1))) return { text, status: "unchanged" };
  if (!force) return { text, status: "kept" };
  const out = [...lines.slice(0, start), ...block, ...lines.slice(end)];
  return { text: out.join(eol) + eol, status: "updated" };
}
