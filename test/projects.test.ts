import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { API_KEY, FakeApi, ORG } from "./fake-api.js";
import { makeCtx, runCli, type TestContext } from "./helpers.js";

let api: FakeApi;
let ctx: TestContext;

const PROJECTS = [
  { id: "obj-1", name: "one", status: "active", region: "us-ca-01", createdAt: "2026-01-01T00:00:00Z", branches: [] },
  { id: "obj-2", name: "two", status: "active", region: "us-ca-01", createdAt: "2026-01-02T00:00:00Z", branches: [] },
];

beforeEach(async () => {
  api = await new FakeApi().start();
  api.on("GET /organizations", { body: [ORG] });
  api.on("GET /projects", { body: PROJECTS });
  api.on("GET /regions", { body: [{ id: "us-ca-01", desc: "US West" }, { id: "eu-01", desc: "EU" }] });
  ctx = makeCtx();
  ctx.env.RELYT_API_URL = api.url;
  ctx.env.RELYT_API_KEY = API_KEY;
});
afterEach(() => api.stop());

describe("projects list", () => {
  it("--json prints exactly the API array", async () => {
    const r = await runCli(ctx, "projects", "list", "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(PROJECTS);
    expect(api.calls("GET /projects")[0]?.query.get("orgId")).toBe("org-aaa");
  });

  it("prints a table", async () => {
    const r = await runCli(ctx, "projects", "list");
    expect(r.stdout.split("\n")[0]).toMatch(/^ID\s+NAME\s+REGION\s+STATUS\s+CREATED$/);
    expect(r.stdout).toContain("obj-2");
  });

  it("ignores non-string fields in the table", async () => {
    api.on("GET /projects", { body: [{ id: "obj-1", name: "one", createdAt: {} }] });
    const r = await runCli(ctx, "projects", "list");
    expect(r.stdout).not.toContain("[object Object]");
  });

  it("asks for --org when there are several organizations", async () => {
    api.on("GET /organizations", { body: [ORG, { id: "org-bbb", name: "Other" }] });
    const r = await runCli(ctx, "projects", "list", "--json");
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stderr).error.code).toBe("ORG_REQUIRED");
    expect((await runCli(ctx, "projects", "list", "--org", "org-bbb")).code).toBe(0);
    expect(api.calls("GET /projects")[0]?.query.get("orgId")).toBe("org-bbb");
  });

  it("maps API errors to exit 1 with code and status", async () => {
    api.on("GET /projects", { status: 500, body: { error: "boom", code: "X" } });
    const r = await runCli(ctx, "projects", "list", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr)).toEqual({ error: { code: "X", message: "boom", status: 500 } });
  });
});

describe("projects create", () => {
  const created = { id: "obj-new", name: "demo", region: "us-ca-01", status: "active", branchSlug: "br-1" };
  const compute = (status: string, host: string | null) => [
    { id: "relyt-c1", status, computeType: "primary", host, poolerHost: host ? `pool.${host}` : null },
  ];

  it("requires --name", async () => {
    expect((await runCli(ctx, "projects", "create")).code).toBe(2);
  });

  it("creates, waits for READY and prints the connection string", async () => {
    let posts = 0;
    api.on("POST /projects", () => (++posts === 1 ? { status: 202, body: { status: "processing" } } : { status: 201, body: created }));
    let polls = 0;
    api.on("GET /projects/obj-new/computes", () => ({
      body: ++polls < 3 ? compute("CREATING", null) : compute("READY", "h1.example.com"),
    }));
    const r = await runCli(ctx, "projects", "create", "--name", "demo", "--wait", "--json");
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(Object.keys(out)).toEqual(["project", "compute", "connectionString"]);
    const body = api.calls("POST /projects")[0]?.body as Record<string, string>;
    expect(body).toMatchObject({ name: "demo", orgId: "org-aaa", region: "us-ca-01" });
    expect(body.password).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(api.calls("POST /projects")[1]?.body).toEqual(body);
    expect(out.connectionString).toBe(
      `postgresql://relytdb_owner:${encodeURIComponent(body.password!)}@h1.example.com/relytdb?sslmode=require`,
    );
    expect(out.compute.status).toBe("READY");
    expect(out.project).toEqual(created);
    expect(ctx.slept.every((ms) => ms === 3000)).toBe(true);
  });

  it("without --wait prints what is known", async () => {
    api.on("POST /projects", { status: 201, body: created });
    api.on("GET /projects/obj-new/computes", { body: compute("CREATING", null) });
    const r = await runCli(ctx, "projects", "create", "--name", "demo", "--region", "eu-01");
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("no host yet");
    expect((api.calls("POST /projects")[0]?.body as { region: string }).region).toBe("eu-01");
    expect(api.calls("GET /regions")).toHaveLength(0);
  });

  it("warns when 202 is followed by 200 (a concurrent identical request created it)", async () => {
    let posts = 0;
    api.on("POST /projects", () => (++posts === 1 ? { status: 202, body: { status: "processing" } } : { status: 200, body: created }));
    api.on("GET /projects/obj-new/computes", { body: compute("READY", "h1.example.com") });
    const r = await runCli(ctx, "projects", "create", "--name", "demo", "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stderr.trim())).toEqual({ warning: expect.objectContaining({ code: "PASSWORD_MAY_BE_STALE" }) });
    expect(posts).toBe(2);
  });

  it("does not warn after 202 then 201", async () => {
    let posts = 0;
    api.on("POST /projects", () => (++posts === 1 ? { status: 202, body: {} } : { status: 201, body: created }));
    api.on("GET /projects/obj-new/computes", { body: compute("READY", "h1.example.com") });
    const r = await runCli(ctx, "projects", "create", "--name", "demo", "--json");
    expect(r.stderr).toBe("");
  });

  it("warns when an identical earlier request answered", async () => {
    api.on("POST /projects", { status: 200, body: created });
    api.on("GET /projects/obj-new/computes", { body: compute("READY", "h1.example.com") });
    const r = await runCli(ctx, "projects", "create", "--name", "demo");
    expect(r.stderr).toContain("may not be the");
  });

  it("times out while waiting", async () => {
    api.on("POST /projects", { status: 201, body: created });
    api.on("GET /projects/obj-new/computes", { body: compute("CREATING", null) });
    const r = await runCli(ctx, "projects", "create", "--name", "demo", "--wait", "--timeout", "10s", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr).error.code).toBe("TIMEOUT");
  });
});
