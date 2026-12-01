import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_API_URL } from "./config.js";
import type { Context } from "./context.js";
import { CliError, UsageError } from "./errors.js";
import { writeTextFile } from "./fsutil.js";
import { upsertTable } from "./toml.js";

export const CLIENTS = ["claude-code", "cursor", "codex"] as const;
export type Client = (typeof CLIENTS)[number];
export const SERVER_NAME = "relyt";
export const API_KEY_ENV = "RELYT_API_KEY";

export type InitStatus = "created" | "added" | "updated" | "unchanged" | "kept" | "skipped";

export interface InitResult {
  client: Client;
  path: string;
  status: InitStatus;
  message?: string;
}

export const DEFAULT_MCP_URL = "https://mcp.relyt.one/mcp";

/** The MCP endpoint for the default API URL; any other API URL needs an explicit --mcp-url. */
export function mcpUrlForApi(apiUrl: string): string | undefined {
  return apiUrl.replace(/\/+$/, "") === DEFAULT_API_URL ? DEFAULT_MCP_URL : undefined;
}

export function codexHome(ctx: Context): string {
  return ctx.env.CODEX_HOME || join(ctx.homedir, ".codex");
}

export function configPath(ctx: Context, client: Client): string {
  switch (client) {
    case "claude-code":
      return join(ctx.cwd, ".mcp.json");
    case "cursor":
      return join(ctx.cwd, ".cursor", "mcp.json");
    case "codex":
      return join(codexHome(ctx), "config.toml");
  }
}

/** The server entry for a JSON config (Claude Code `.mcp.json`, Cursor `mcp.json`). */
export function jsonEntry(client: "claude-code" | "cursor", url: string, apiKeyHeader: boolean): Record<string, unknown> {
  // Claude Code expands ${VAR}; Cursor expands ${env:VAR}. The key itself is never written.
  const ref = client === "cursor" ? `\${env:${API_KEY_ENV}}` : `\${${API_KEY_ENV}}`;
  const entry: Record<string, unknown> = client === "claude-code" ? { type: "http", url } : { url };
  if (apiKeyHeader) entry.headers = { Authorization: `Bearer ${ref}` };
  return entry;
}

function upsertJson(
  path: string,
  entry: Record<string, unknown>,
  force: boolean,
): { status: InitStatus; text?: string } {
  let doc: Record<string, unknown> = {};
  let exists = false;
  if (existsSync(path)) {
    exists = true;
    const raw = readFileSync(path, "utf8");
    if (raw.trim()) {
      try {
        doc = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        throw new CliError(`${path} is not valid JSON; fix it and run again`, { code: "INVALID_FILE" });
      }
      if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
        throw new CliError(`${path} does not contain a JSON object`, { code: "INVALID_FILE" });
      }
    }
  }
  const servers = doc.mcpServers;
  if (servers !== undefined && (typeof servers !== "object" || servers === null || Array.isArray(servers))) {
    throw new CliError(`${path}: "mcpServers" is not an object`, { code: "INVALID_FILE" });
  }
  const map = (servers ?? {}) as Record<string, unknown>;
  const current = map[SERVER_NAME];
  if (current !== undefined) {
    if (JSON.stringify(current) === JSON.stringify(entry)) return { status: "unchanged" };
    if (!force) return { status: "kept" };
  }
  doc.mcpServers = { ...map, [SERVER_NAME]: entry };
  return {
    status: current !== undefined ? "updated" : exists ? "added" : "created",
    text: JSON.stringify(doc, null, 2) + "\n",
  };
}

export function writeClientConfig(
  ctx: Context,
  client: Client,
  opts: { url: string; apiKeyHeader: boolean; force: boolean },
): InitResult {
  const path = configPath(ctx, client);
  if (client === "codex") {
    const exists = existsSync(path);
    const text = exists ? readFileSync(path, "utf8") : "";
    const values: Array<[string, string]> = [["url", opts.url]];
    if (opts.apiKeyHeader) values.push(["bearer_token_env_var", API_KEY_ENV]);
    const r = upsertTable(text, ["mcp_servers", SERVER_NAME], values, opts.force);
    if (r.status === "conflict") {
      return {
        client,
        path,
        status: "kept",
        message: `"${SERVER_NAME}" is defined with dotted keys or an inline table; edit it by hand`,
      };
    }
    if (r.status === "added" || r.status === "updated") writeTextFile(path, r.text);
    return { client, path, status: r.status === "added" && !exists ? "created" : r.status };
  }
  const r = upsertJson(path, jsonEntry(client, opts.url, opts.apiKeyHeader), opts.force);
  if (r.text !== undefined) writeTextFile(path, r.text);
  return { client, path, status: r.status };
}

export function parseClients(value: string | undefined): Client[] | undefined {
  if (value === undefined) return undefined;
  const list = value
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const aliases: Record<string, Client> = { claude: "claude-code", "claude-code": "claude-code", cursor: "cursor", codex: "codex" };
  const out: Client[] = [];
  for (const name of list) {
    const c = aliases[name];
    if (!c) throw new UsageError(`Unknown client "${name}"`, { hint: `Supported clients: ${CLIENTS.join(", ")}` });
    if (!out.includes(c)) out.push(c);
  }
  if (!out.length) throw new UsageError("--client needs at least one client");
  return out;
}
