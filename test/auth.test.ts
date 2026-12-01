import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { API_KEY, FakeApi, ORG } from "./fake-api.js";
import { makeCtx, runCli, type TestContext } from "./helpers.js";

let api: FakeApi;
let ctx: TestContext;

beforeEach(async () => {
  api = await new FakeApi().start();
  api.on("GET /organizations", (r) =>
    r.headers["x-api-key"] === API_KEY ? { body: [ORG] } : { status: 401, body: { error: "Invalid API key" } },
  );
  ctx = makeCtx();
  ctx.env.RELYT_API_URL = api.url;
});
afterEach(() => api.stop());

const credsPath = () => join(ctx.env.RELYT_CONFIG_DIR as string, "credentials.json");

describe("login", () => {
  it("validates and saves the key with private permissions, without echoing it", async () => {
    const r = await runCli(ctx, "login", "--api-key", API_KEY);
    expect(r.code).toBe(0);
    expect(r.stdout + r.stderr).not.toContain(API_KEY);
    expect(r.stdout).toContain("Acme (org-aaa)");
    const saved = JSON.parse(readFileSync(credsPath(), "utf8"));
    expect(saved).toMatchObject({ apiKey: API_KEY, apiUrl: api.url });
    if (process.platform !== "win32") {
      expect(statSync(credsPath()).mode & 0o777).toBe(0o600);
      expect(statSync(ctx.env.RELYT_CONFIG_DIR as string).mode & 0o777).toBe(0o700);
    }
    expect(api.calls("GET /organizations")[0]?.headers["x-api-key"]).toBe(API_KEY);
  });

  it("reads the key from stdin with --api-key - or when piped", async () => {
    ctx.stdinText = `${API_KEY}\n`;
    expect((await runCli(ctx, "login", "--api-key", "-")).code).toBe(0);
    expect(JSON.parse(readFileSync(credsPath(), "utf8")).apiKey).toBe(API_KEY);
    ctx.stdinText = `  ${API_KEY}  \n`;
    expect((await runCli(ctx, "login")).code).toBe(0);
  });

  it("prompts without echo on a terminal", async () => {
    ctx.stdinIsTTY = true;
    ctx.answers.push(API_KEY);
    expect((await runCli(ctx, "login")).code).toBe(0);
  });

  it("prints stable JSON", async () => {
    const r = await runCli(ctx, "login", "--api-key", API_KEY, "--json");
    expect(JSON.parse(r.stdout)).toEqual({
      loggedIn: true,
      apiUrl: api.url,
      credentialsPath: credsPath(),
      organizations: [{ id: "org-aaa", name: "Acme" }],
    });
  });

  it("rejects a bad key and saves nothing", async () => {
    const r = await runCli(ctx, "login", "--api-key", "wrong-key", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr).error).toMatchObject({ code: "INVALID_API_KEY", status: 401 });
    expect(existsSync(credsPath())).toBe(false);
  });

  it("refuses a symlinked credentials file", async () => {
    if (process.platform === "win32") return;
    mkdirSync(ctx.env.RELYT_CONFIG_DIR as string, { recursive: true });
    const target = join(ctx.homedir, "victim");
    writeFileSync(target, "keep");
    symlinkSync(target, credsPath());
    const r = await runCli(ctx, "login", "--api-key", API_KEY, "--json");
    expect(JSON.parse(r.stderr).error.code).toBe("SYMLINK_REFUSED");
    expect(readFileSync(target, "utf8")).toBe("keep");
  });

  it("times out slow requests", async () => {
    api.on("GET /organizations", () => new Promise((res) => setTimeout(() => res({ body: [ORG] }), 1000)));
    ctx.env.RELYT_HTTP_TIMEOUT = "0.1";
    const r = await runCli(ctx, "login", "--api-key", API_KEY, "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr).error.code).toBe("TIMEOUT");
  });

  it("prints notes as JSON lines with --json", async () => {
    ctx.env.RELYT_API_KEY = "other";
    const r = await runCli(ctx, "login", "--api-key", API_KEY, "--json");
    expect(JSON.parse(r.stderr.trim()).warning.code).toBe("ENV_KEY_PRECEDENCE");
  });

  it("fails with exit 2 when no key is given", async () => {
    ctx.stdinText = "";
    expect((await runCli(ctx, "login")).code).toBe(2);
  });
});

describe("logout", () => {
  it("removes the saved key", async () => {
    await runCli(ctx, "login", "--api-key", API_KEY);
    const r = await runCli(ctx, "logout", "--json");
    expect(JSON.parse(r.stdout)).toEqual({ loggedOut: true, removed: true, credentialsPath: credsPath() });
    expect(existsSync(credsPath())).toBe(false);
    expect(JSON.parse((await runCli(ctx, "logout", "--json")).stdout).removed).toBe(false);
  });
});

describe("credentials precedence", () => {
  it("prefers RELYT_API_KEY over the saved key", async () => {
    api.on("GET /projects", (r) => ({ body: [{ id: "obj-1", key: r.headers["x-api-key"] }] }));
    await runCli(ctx, "login", "--api-key", API_KEY);
    ctx.env.RELYT_API_KEY = "env-key";
    await runCli(ctx, "projects", "list", "--org", "org-aaa", "--json");
    expect(api.calls("GET /projects")[0]?.headers["x-api-key"]).toBe("env-key");
  });

  it("uses XDG_CONFIG_HOME when RELYT_CONFIG_DIR is unset", async () => {
    delete ctx.env.RELYT_CONFIG_DIR;
    ctx.env.XDG_CONFIG_HOME = join(ctx.homedir, "xdg");
    expect((await runCli(ctx, "login", "--api-key", API_KEY)).code).toBe(0);
    expect(existsSync(join(ctx.homedir, "xdg", "relyt", "credentials.json"))).toBe(true);
  });

  it("reports NOT_LOGGED_IN without a key", async () => {
    const r = await runCli(ctx, "projects", "list", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr).error.code).toBe("NOT_LOGGED_IN");
  });
});
