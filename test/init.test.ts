import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { mcpUrlForApi } from "../src/mcp.js";
import { upsertTable } from "../src/toml.js";
import { makeCtx, runCli, type TestContext } from "./helpers.js";

let ctx: TestContext;
const PROD_MCP = "https://mcp.relyt.one/mcp";

beforeEach(() => {
  ctx = makeCtx();
  ctx.env.CODEX_HOME = join(ctx.homedir, "codex-home");
});

const read = (p: string) => readFileSync(p, "utf8");
const readJson = (p: string) => JSON.parse(read(p));
const claudePath = () => join(ctx.cwd, ".mcp.json");
const cursorPath = () => join(ctx.cwd, ".cursor", "mcp.json");
const codexPath = () => join(ctx.env.CODEX_HOME as string, "config.toml");

describe("MCP URL", () => {
  it("is derived from known API URLs", () => {
    expect(mcpUrlForApi("https://relyt.one/api/v1")).toBe(PROD_MCP);
    expect(mcpUrlForApi("https://relyt.one/api/v1/")).toBe(PROD_MCP);
    expect(mcpUrlForApi("https://api.example.com/api/v1")).toBeUndefined();
    expect(mcpUrlForApi("http://127.0.0.1:3000/api/v1")).toBeUndefined();
  });

  it("requires --mcp-url for other API URLs", async () => {
    const r = await runCli(ctx, "init", "--api-url", "http://127.0.0.1:9/api/v1", "--json");
    expect(r.code).toBe(2);
    const ok = await runCli(ctx, "init", "--api-url", "http://127.0.0.1:9/api/v1", "--mcp-url", "http://127.0.0.1:9/mcp", "--client", "claude");
    expect(ok.code).toBe(0);
    expect(readJson(claudePath()).mcpServers.relyt.url).toBe("http://127.0.0.1:9/mcp");
  });

  it("needs --mcp-url for any API URL other than the default", async () => {
    ctx.env.RELYT_API_URL = "https://api.example.com/api/v1";
    expect((await runCli(ctx, "init", "--client", "cursor")).code).toBe(2);
    await runCli(ctx, "init", "--client", "cursor", "--mcp-url", "https://mcp.example.com/mcp");
    expect(readJson(cursorPath()).mcpServers.relyt.url).toBe("https://mcp.example.com/mcp");
  });
});

describe("init (OAuth default)", () => {
  it("writes Claude Code and Cursor configs, skips Codex when absent", async () => {
    const r = await runCli(ctx, "init", "--json");
    expect(r.code).toBe(0);
    expect(readJson(claudePath())).toEqual({ mcpServers: { relyt: { type: "http", url: PROD_MCP } } });
    expect(readJson(cursorPath())).toEqual({ mcpServers: { relyt: { url: PROD_MCP } } });
    expect(existsSync(codexPath())).toBe(false);
    expect(JSON.parse(r.stdout)).toEqual({
      mcpUrl: PROD_MCP,
      auth: "oauth",
      clients: [
        { client: "claude-code", path: claudePath(), status: "created" },
        { client: "cursor", path: cursorPath(), status: "created" },
        { client: "codex", path: ctx.env.CODEX_HOME, status: "skipped", message: "Codex is not set up on this machine" },
      ],
    });
  });

  it("writes Codex when its home exists or it is asked for", async () => {
    await runCli(ctx, "init", "--client", "codex");
    expect(read(codexPath())).toBe(`[mcp_servers.relyt]\nurl = "${PROD_MCP}"\n`);
  });

  it("is idempotent", async () => {
    await runCli(ctx, "init", "--client", "claude-code,cursor,codex");
    const before = [read(claudePath()), read(cursorPath()), read(codexPath())];
    const r = await runCli(ctx, "init", "--client", "claude-code,cursor,codex", "--json");
    expect(JSON.parse(r.stdout).clients.map((c: { status: string }) => c.status)).toEqual(["unchanged", "unchanged", "unchanged"]);
    expect([read(claudePath()), read(cursorPath()), read(codexPath())]).toEqual(before);
  });
});

describe("init --api-key-header", () => {
  it("references the environment variable and never the key", async () => {
    ctx.env.RELYT_API_KEY = "secret-key-value";
    await runCli(ctx, "init", "--client", "claude-code,cursor,codex", "--api-key-header");
    expect(readJson(claudePath()).mcpServers.relyt).toEqual({
      type: "http",
      url: PROD_MCP,
      headers: { Authorization: "Bearer ${RELYT_API_KEY}" },
    });
    expect(readJson(cursorPath()).mcpServers.relyt).toEqual({
      url: PROD_MCP,
      headers: { Authorization: "Bearer ${env:RELYT_API_KEY}" },
    });
    expect(read(codexPath())).toBe(`[mcp_servers.relyt]\nurl = "${PROD_MCP}"\nbearer_token_env_var = "RELYT_API_KEY"\n`);
    for (const p of [claudePath(), cursorPath(), codexPath()]) expect(read(p)).not.toContain("secret-key-value");
  });
});

describe("init merges with existing files", () => {
  it("keeps other servers and an existing relyt entry unless --force", async () => {
    const other = { command: "npx", args: ["other"] };
    writeFileSync(claudePath(), JSON.stringify({ mcpServers: { other, relyt: { type: "http", url: "https://old" } }, extra: 1 }));
    mkdirSync(join(ctx.cwd, ".cursor"));
    writeFileSync(cursorPath(), JSON.stringify({ mcpServers: { other } }));
    mkdirSync(ctx.env.CODEX_HOME as string);
    writeFileSync(
      codexPath(),
      'model = "x"\n\n[mcp_servers.relyt]\nurl = "https://old"\n\n[mcp_servers.relyt.env]\nA = "1"\n\n# other\n[mcp_servers.other]\ncommand = "o"\n',
    );

    let r = await runCli(ctx, "init", "--json");
    expect(JSON.parse(r.stdout).clients.map((c: { status: string }) => c.status)).toEqual(["kept", "added", "kept"]);
    expect(readJson(claudePath()).mcpServers.relyt.url).toBe("https://old");
    expect(readJson(cursorPath())).toEqual({ mcpServers: { other, relyt: { url: PROD_MCP } } });

    r = await runCli(ctx, "init", "--force", "--json");
    expect(JSON.parse(r.stdout).clients.map((c: { status: string }) => c.status)).toEqual(["updated", "unchanged", "updated"]);
    expect(readJson(claudePath())).toEqual({ mcpServers: { other, relyt: { type: "http", url: PROD_MCP } }, extra: 1 });
    expect(read(codexPath())).toBe(
      `model = "x"\n\n[mcp_servers.relyt]\nurl = "${PROD_MCP}"\n\n# other\n[mcp_servers.other]\ncommand = "o"\n`,
    );
  });

  it("refuses to overwrite invalid JSON", async () => {
    writeFileSync(claudePath(), "{ not json");
    const r = await runCli(ctx, "init", "--client", "claude-code");
    expect(r.code).toBe(1);
    expect(read(claudePath())).toBe("{ not json");
  });

  it("refuses to write through a symlink", async () => {
    if (process.platform === "win32") return;
    const target = join(ctx.homedir, "elsewhere.json");
    writeFileSync(target, "{}");
    symlinkSync(target, claudePath());
    const r = await runCli(ctx, "init", "--client", "claude-code", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr).error.code).toBe("SYMLINK_REFUSED");
    expect(read(target)).toBe("{}");
  });

  it("rejects unknown clients", async () => {
    expect((await runCli(ctx, "init", "--client", "vim")).code).toBe(2);
  });
});

describe("upsertTable", () => {
  const T = ["mcp_servers", "relyt"];
  it("appends to a file without a trailing newline", () => {
    expect(upsertTable('a = 1', T, [["url", "u"]], false)).toEqual({ text: 'a = 1\n\n[mcp_servers.relyt]\nurl = "u"\n', status: "added" });
  });
  it("matches quoted header keys", () => {
    expect(upsertTable('[ mcp_servers . "relyt" ]\nurl = "u"\n', T, [["url", "u"]], false).status).toBe("unchanged");
  });
  it("does not touch dotted-key or inline definitions", () => {
    expect(upsertTable('[mcp_servers]\nrelyt.url = "x"\n', T, [["url", "u"]], true).status).toBe("conflict");
    expect(upsertTable('mcp_servers.relyt = { url = "x" }\n', T, [["url", "u"]], true).status).toBe("conflict");
    expect(upsertTable('[mcp_servers]\nother = { url = "x" }\n', T, [["url", "u"]], true).status).toBe("added");
  });
  it("escapes strings", () => {
    expect(upsertTable("", T, [["url", 'a"b\\c']], false).text).toBe('[mcp_servers.relyt]\nurl = "a\\"b\\\\c"\n');
  });
  it("keeps CRLF", () => {
    expect(upsertTable("a = 1\r\n", T, [["url", "u"]], false).text).toBe('a = 1\r\n\r\n[mcp_servers.relyt]\r\nurl = "u"\r\n');
  });
});
