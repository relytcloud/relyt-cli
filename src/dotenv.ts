import { readFileSync, writeFileSync } from "node:fs";
import { CliError } from "./errors.js";
import { refuseSymlink } from "./fsutil.js";

const LINE = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)\s*=\s*(.*)$/;

function unquote(raw: string): string {
  const v = raw.trim();
  const q = v[0];
  if ((q === '"' || q === "'") && v.length >= 2) {
    let end = v.indexOf(q, 1);
    while (q === '"' && end > 0 && v[end - 1] === "\\") end = v.indexOf(q, end + 1);
    const inner = end > 0 ? v.slice(1, end) : v.slice(1);
    return q === '"' ? inner.replace(/\\n/g, "\n").replace(/\\(["\\])/g, "$1") : inner;
  }
  const hash = v.search(/\s#/);
  return (hash >= 0 ? v.slice(0, hash) : v).trim();
}

/** Parse KEY=value lines (last one wins). */
export function parseDotenv(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const m = LINE.exec(line);
    if (m && !line.trimStart().startsWith("#")) out.set(m[1] as string, unquote(m[2] as string));
  }
  return out;
}

export function readDotenv(path: string): Map<string, string> | undefined {
  try {
    return parseDotenv(readFileSync(path, "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

/**
 * Values made only of URL-safe characters are written unquoted; anything else is single-quoted, which
 * dotenv loaders and shells take literally (no `$` or backtick expansion). Values that cannot be
 * single-quoted are refused.
 */
export function formatValue(value: string): string {
  if (/^[A-Za-z0-9_./:@?=&%+,~-]*$/.test(value)) return value;
  if (/['\r\n]/.test(value)) {
    throw new CliError("Refusing to write a .env value containing a quote or a line break", { code: "INVALID_VALUE" });
  }
  return `'${value}'`;
}

/**
 * Set the given variables in .env text. Existing lines for these keys are rewritten in place (keeping an
 * `export ` prefix); every other line is kept as is; missing keys are appended.
 */
export function mergeDotenv(text: string, updates: Array<[string, string]>): string {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text === "" ? [] : text.split(/\r?\n/);
  const hadTrailingNewline = text === "" || /\n$/.test(text);
  if (hadTrailingNewline && lines.length && lines[lines.length - 1] === "") lines.pop();
  const values = new Map(updates);
  const pending = new Map(updates);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    if (line.trimStart().startsWith("#")) continue;
    const m = LINE.exec(line);
    if (!m) continue;
    const key = m[1] as string;
    const value = values.get(key);
    if (value === undefined) continue;
    const prefix = /^\s*export\s+/.test(line) ? "export " : "";
    lines[i] = `${prefix}${key}=${formatValue(value)}`;
    pending.delete(key);
  }
  for (const [key, value] of pending) lines.push(`${key}=${formatValue(value)}`);
  return lines.join(eol) + eol;
}

/** Update (or create with mode 0600) a .env file. Returns whether it was created. */
export function writeDotenv(path: string, updates: Array<[string, string]>): { created: boolean } {
  refuseSymlink(path);
  let text: string | undefined;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
  const merged = mergeDotenv(text ?? "", updates);
  if (text === undefined) {
    writeFileSync(path, merged, { mode: 0o600, flag: "wx" });
    return { created: true };
  }
  writeFileSync(path, merged);
  return { created: false };
}

/** Write DATABASE_URL (pooled when available) and DATABASE_URL_DIRECT to a .env file. */
export function writeDatabaseUrls(path: string, direct: string, pooled: string | null | undefined) {
  return writeDotenv(path, [
    ["DATABASE_URL", pooled || direct],
    ["DATABASE_URL_DIRECT", direct],
  ]);
}
