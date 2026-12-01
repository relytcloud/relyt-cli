import { chmodSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { API_KEY, FakeApi, ORG } from "./fake-api.js";
import { makeCtx, runCli, type TestContext } from "./helpers.js";

let api: FakeApi;
let ctx: TestContext;

const COMPUTES = [
  { id: "relyt-c1", status: "READY", computeType: "primary", host: "h1.example.com", poolerHost: "p1.example.com" },
  { id: "relyt-r1", status: "READY", computeType: "replica", host: "r1.example.com", poolerHost: null },
];

beforeEach(async () => {
  api = await new FakeApi().start();
  api.on("GET /organizations", { body: [ORG] });
  api.on("GET /projects", { body: [{ id: "obj-1", name: "one" }] });
  api.on("GET /projects/obj-1/computes", { body: COMPUTES });
  api.on("GET /projects/obj-9/computes", { body: [{ ...COMPUTES[0], id: "relyt-c9", poolerHost: null }] });
  api.on("PUT /roles/relytdb_owner/change-password", { body: { success: true, data: {} } });
  ctx = makeCtx();
  ctx.env.RELYT_API_URL = api.url;
  ctx.env.RELYT_API_KEY = API_KEY;
});
afterEach(() => api.stop());

const newPassword = () =>
  (api.calls("PUT /roles/relytdb_owner/change-password").at(-1)?.body as { newPassword: string }).newPassword;

describe("connection-string", () => {
  it("refuses to rotate without --yes (exit 2, no API calls)", async () => {
    const r = await runCli(ctx, "connection-string", "--json");
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stderr).error.code).toBe("CONFIRMATION_REQUIRED");
    expect(api.requests).toHaveLength(0);
  });

  it("rotates the password and prints the direct URL", async () => {
    const r = await runCli(ctx, "connection-string", "--yes");
    expect(r.code).toBe(0);
    const put = api.calls("PUT /roles/relytdb_owner/change-password")[0];
    expect(put?.body).toMatchObject({ computeSlug: "relyt-c1" });
    expect(put?.headers["x-api-key"]).toBe(API_KEY);
    expect(r.stdout.trim()).toBe(
      `postgresql://relytdb_owner:${encodeURIComponent(newPassword())}@h1.example.com/relytdb?sslmode=require`,
    );
    expect(r.stderr).toContain("rotated");
  });

  it("supports --pooled, --role, --database and --json", async () => {
    api.on("PUT /roles/app%20user/change-password", { body: { success: true } });
    const r = await runCli(
      ctx, "connection-string", "--project", "obj-1", "--role", "app user", "--database", "my db", "--pooled", "--yes", "--json",
    );
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    const pw = (api.calls("PUT /roles/app%20user/change-password")[0]?.body as { newPassword: string }).newPassword;
    expect(out).toEqual({
      projectId: "obj-1",
      computeId: "relyt-c1",
      role: "app user",
      database: "my db",
      pooled: true,
      connectionString: `postgresql://app%20user:${encodeURIComponent(pw)}@p1.example.com/my%20db?sslmode=require`,
    });
    expect(api.calls("GET /organizations")).toHaveLength(0);
  });

  it("checks --pooled against the compute before rotating", async () => {
    const r = await runCli(ctx, "connection-string", "--project", "obj-9", "--pooled", "--yes", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr).error.code).toBe("NO_POOLER");
    expect(api.requests.some((q) => q.method === "PUT")).toBe(false);
  });

  it("asks on a terminal and stops on no", async () => {
    ctx.stdinIsTTY = ctx.stdoutIsTTY = true;
    ctx.answers.push("n");
    expect((await runCli(ctx, "connection-string")).code).toBe(2);
    expect(api.calls("PUT /roles/relytdb_owner/change-password")).toHaveLength(0);
    ctx.answers.push("y");
    expect((await runCli(ctx, "connection-string")).code).toBe(0);
    expect(api.calls("PUT /roles/relytdb_owner/change-password")).toHaveLength(1);
  });

  it("needs --project when the organization has several", async () => {
    api.on("GET /projects", { body: [{ id: "obj-1" }, { id: "obj-2" }] });
    const r = await runCli(ctx, "connection-string", "--yes", "--json");
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stderr).error.code).toBe("PROJECT_REQUIRED");
  });

  it("fails when the compute has no host yet", async () => {
    api.on("GET /projects/obj-1/computes", { body: [{ id: "relyt-c1", status: "CREATING", computeType: "primary", host: null }] });
    const r = await runCli(ctx, "connection-string", "--yes", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr).error.code).toBe("COMPUTE_NOT_READY");
  });

  it("surfaces read-only key errors", async () => {
    api.on("PUT /roles/relytdb_owner/change-password", { status: 403, body: { error: "read only", code: "API_KEY_READ_ONLY" } });
    const r = await runCli(ctx, "connection-string", "--yes");
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("read-write API key");
  });
});

describe("env pull", () => {
  it("creates .env with mode 0600 and both URLs", async () => {
    const r = await runCli(ctx, "env", "pull", "--yes", "--json");
    expect(r.code).toBe(0);
    const path = join(ctx.cwd, ".env");
    const pw = encodeURIComponent(newPassword());
    expect(readFileSync(path, "utf8")).toBe(
      `DATABASE_URL=postgresql://relytdb_owner:${pw}@p1.example.com/relytdb?sslmode=require\n` +
        `DATABASE_URL_DIRECT=postgresql://relytdb_owner:${pw}@h1.example.com/relytdb?sslmode=require\n`,
    );
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(JSON.parse(r.stdout)).toEqual({
      mode: "api-key",
      file: path,
      created: true,
      projectId: "obj-1",
      computeId: "relyt-c1",
      role: "relytdb_owner",
      database: "relytdb",
      pooled: true,
      variables: ["DATABASE_URL", "DATABASE_URL_DIRECT"],
    });
    expect(r.stdout).not.toContain("postgresql://");
  });

  it("updates only the two variables and uses RELYT_PROJECT_ID from the file", async () => {
    const path = join(ctx.cwd, "app.env");
    writeFileSync(path, "# keep me\nFOO=bar\nexport DATABASE_URL=old\nRELYT_PROJECT_ID=obj-9\nZED='x y'\n", { mode: 0o644 });
    const r = await runCli(ctx, "env", "pull", "--file", "app.env", "--yes");
    expect(r.code).toBe(0);
    const pw = encodeURIComponent(newPassword());
    const direct = `postgresql://relytdb_owner:${pw}@h1.example.com/relytdb?sslmode=require`;
    expect(readFileSync(path, "utf8")).toBe(
      `# keep me\nFOO=bar\nexport DATABASE_URL=${direct}\nRELYT_PROJECT_ID=obj-9\nZED='x y'\nDATABASE_URL_DIRECT=${direct}\n`,
    );
    expect(api.calls("GET /projects")).toHaveLength(0);
    expect((api.calls("PUT /roles/relytdb_owner/change-password")[0]?.body as { computeSlug: string }).computeSlug).toBe("relyt-c9");
    if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o644);
  });

  it("requires --yes", async () => {
    expect((await runCli(ctx, "env", "pull")).code).toBe(2);
  });

  it("accepts an absolute --file path", async () => {
    const dir = join(ctx.homedir, "proj");
    mkdirSync(dir);
    const r = await runCli(ctx, "env", "pull", "--file", join(dir, ".env"), "--yes", "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout).file).toBe(join(dir, ".env"));
    expect(readFileSync(join(dir, ".env"), "utf8")).toContain("DATABASE_URL_DIRECT=");
  });

  it("does not rotate when the .env file cannot be written", async () => {
    let r = await runCli(ctx, "env", "pull", "--file", "missing-dir/.env", "--yes", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr).error.code).toBe("NOT_WRITABLE");
    if (process.platform !== "win32") {
      const target = join(ctx.homedir, "target.env");
      writeFileSync(target, "X=1\n");
      symlinkSync(target, join(ctx.cwd, ".env"));
      r = await runCli(ctx, "env", "pull", "--yes", "--json");
      expect(JSON.parse(r.stderr).error.code).toBe("SYMLINK_REFUSED");
      expect(readFileSync(target, "utf8")).toBe("X=1\n");
    }
    expect(api.requests.some((q) => q.method === "PUT")).toBe(false);
  });

  it("prints the new URLs when the write fails after the rotation", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const path = join(ctx.cwd, ".env");
    writeFileSync(path, "A=1\n");
    // The file becomes read-only while the password is being changed.
    api.on("PUT /roles/relytdb_owner/change-password", () => {
      chmodSync(path, 0o400);
      return { body: { success: true } };
    });
    let r = await runCli(ctx, "env", "pull", "--yes");
    expect(r.code).toBe(1);
    const pw = encodeURIComponent(newPassword());
    expect(r.stderr).toContain("could not be written");
    expect(r.stderr).toContain(`DATABASE_URL_DIRECT=postgresql://relytdb_owner:${pw}@h1.example.com/relytdb?sslmode=require`);

    chmodSync(path, 0o600);
    r = await runCli(ctx, "env", "pull", "--yes", "--json");
    const lines = r.stderr.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines[0].warning).toMatchObject({ code: "ENV_WRITE_FAILED", values: { DATABASE_URL_DIRECT: expect.stringContaining("postgresql://") } });
    expect(lines[1].error.code).toBe("ENV_WRITE_FAILED");
  });
});
