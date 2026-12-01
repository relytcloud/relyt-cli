import { existsSync } from "node:fs";
import { bool, str, type Command } from "../command.js";
import { UsageError } from "../errors.js";
import { API_KEY_ENV, codexHome, mcpUrlForApi, parseClients, writeClientConfig, type Client, type InitResult } from "../mcp.js";
import { printJson, println } from "../output.js";
import { apiUrl, isJson } from "./common.js";

const LABEL: Record<Client, string> = { "claude-code": "Claude Code", cursor: "Cursor", codex: "Codex" };

const STATUS_TEXT: Record<InitResult["status"], string> = {
  created: "created",
  added: "added the relyt server to",
  updated: "replaced the relyt server in",
  unchanged: "already up to date:",
  kept: "kept the existing relyt server in (use --force to replace it)",
  skipped: "skipped",
};

export const init: Command = {
  name: "init",
  summary: "Configure the Relyt MCP server for Claude Code, Cursor and Codex",
  usage: "[--client claude-code,cursor,codex] [--api-key-header] [--force]",
  description: [
    "Writes a remote MCP server entry named relyt:",
    "  claude-code  ./.mcp.json",
    "  cursor       ./.cursor/mcp.json",
    "  codex        $CODEX_HOME/config.toml (default ~/.codex/config.toml)",
    "Default clients: claude-code and cursor, plus codex when its config directory exists.",
    "By default the client signs in with OAuth in the browser. With --api-key-header the client sends",
    `"Authorization: Bearer <key>" read from the ${API_KEY_ENV} environment variable; the key itself is`,
    "never written. Other servers and settings in these files are kept. An existing relyt entry is kept",
    "unless --force is given.",
  ].join("\n"),
  options: {
    client: { type: "string", value: "list", description: "Comma-separated clients: claude-code, cursor, codex" },
    "mcp-url": { type: "string", value: "url", description: "MCP endpoint (default: derived from the API URL)" },
    "api-key-header": { type: "boolean", description: `Authenticate with ${API_KEY_ENV} instead of OAuth` },
    force: { type: "boolean", description: "Replace an existing relyt entry" },
  },
  async run(ctx, { values }) {
    const explicit = parseClients(str(values, "client"));
    const api = apiUrl(ctx, values);
    const url = str(values, "mcp-url") ?? mcpUrlForApi(api);
    if (!url) {
      throw new UsageError(`Cannot derive the MCP URL from the API URL ${api}`, { hint: "Pass --mcp-url <url>." });
    }
    try {
      new URL(url);
    } catch {
      throw new UsageError(`Invalid --mcp-url: ${url}`);
    }
    const apiKeyHeader = bool(values, "api-key-header");
    const force = bool(values, "force");
    const clients: Client[] = explicit ?? ["claude-code", "cursor", "codex"];
    const results: InitResult[] = clients.map((client) => {
      if (!explicit && client === "codex" && !existsSync(codexHome(ctx))) {
        return { client, path: codexHome(ctx), status: "skipped", message: "Codex is not set up on this machine" };
      }
      return writeClientConfig(ctx, client, { url, apiKeyHeader, force });
    });

    if (isJson(values)) {
      printJson(ctx, { mcpUrl: url, auth: apiKeyHeader ? "api-key-header" : "oauth", clients: results });
      return;
    }
    for (const r of results) {
      println(ctx, `${LABEL[r.client]}: ${STATUS_TEXT[r.status]} ${r.status === "skipped" ? `(${r.message})` : r.path}`);
      if (r.message && r.status !== "skipped") println(ctx, `  ${r.message}`);
    }
    println(ctx, "");
    println(ctx, `MCP server: ${url}`);
    if (apiKeyHeader) println(ctx, `Set ${API_KEY_ENV} in the environment your client starts from.`);
    else println(ctx, "Restart your client; it opens the browser to sign in to Relyt the first time it connects.");
  },
};
