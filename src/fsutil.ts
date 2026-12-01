import { randomBytes } from "node:crypto";
import { accessSync, chmodSync, constants, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { CliError } from "./errors.js";

/** Read and parse a JSON file. Returns undefined when it does not exist. */
export function readJsonFile<T>(path: string): T | undefined {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new CliError(`${path} is not valid JSON; fix or remove it`, { code: "INVALID_FILE" });
  }
}

function lstatOrUndefined(path: string) {
  try {
    return lstatSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw err;
  }
}

/** Refuse to write through a symbolic link (or onto anything that is not a regular file). */
export function refuseSymlink(path: string): void {
  const st = lstatOrUndefined(path);
  if (st?.isSymbolicLink()) {
    throw new CliError(`${path} is a symbolic link; refusing to write through it`, {
      code: "SYMLINK_REFUSED",
      hint: "Replace the link with a regular file, or choose another path.",
    });
  }
  if (st && !st.isFile()) throw new CliError(`${path} is not a regular file`, { code: "NOT_A_FILE" });
}

/**
 * Check, without writing, that `path` can be written: an existing regular writable file (not a symlink),
 * or a new file in an existing writable directory.
 */
export function assertWritable(path: string): void {
  refuseSymlink(path);
  const exists = lstatOrUndefined(path) !== undefined;
  const target = exists ? path : dirname(path);
  if (!exists && !lstatOrUndefined(target)?.isDirectory()) {
    throw new CliError(`Directory ${target} does not exist`, { code: "NOT_WRITABLE" });
  }
  try {
    accessSync(target, constants.W_OK);
  } catch {
    throw new CliError(`${target} is not writable`, { code: "NOT_WRITABLE" });
  }
}

/** Write a file only its owner can read (0600) in a directory only its owner can enter (0700). */
export function writeSecretFile(path: string, content: string): void {
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    chmodSync(dir, 0o700);
  } catch {
    // not fatal (for example on Windows)
  }
  refuseSymlink(path);
  const tmp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600, flag: "wx" });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

/** Write a regular file, creating its directory. Existing files keep their permissions; symlinks are refused. */
export function writeTextFile(path: string, content: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true });
  refuseSymlink(path);
  const exists = lstatOrUndefined(path) !== undefined;
  if (exists || mode === undefined) writeFileSync(path, content);
  else writeFileSync(path, content, { mode, flag: "wx" });
}
