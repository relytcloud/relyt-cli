import { createHash } from "node:crypto";

// Count hashing so the difficulty check can be shown to happen before any work.
vi.mock("node:crypto", async (importOriginal) => {
  const orig = await importOriginal<typeof import("node:crypto")>();
  return { ...orig, createHash: vi.fn(orig.createHash) };
});
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { leadingZeroBits, solvePow } from "../src/agent.js";
import { API_KEY, FakeApi, ORG } from "./fake-api.js";
import { makeCtx, runCli, type TestContext } from "./helpers.js";

// The reference solver from the API description.
const zeroBits = (d: Uint8Array) => {
  let n = 0;
  for (const b of d) {
    if (b) return n + Math.clz32(b) - 24;
    n += 8;
  }
  return n;
};
const sha = (s: string) => createHash("sha256").update(s).digest();

describe("proof of work", () => {
  it("counts leading zero bits like the reference", () => {
    for (const bytes of [[0, 0, 1], [0x80], [0x01], [0, 0x0f], [0, 0, 0, 0]]) {
      expect(leadingZeroBits(Uint8Array.from(bytes))).toBe(zeroBits(Uint8Array.from(bytes)));
    }
    for (let i = 0; i < 200; i++) expect(leadingZeroBits(sha(`x${i}`))).toBe(zeroBits(sha(`x${i}`)));
  });

  it("finds solutions that meet the difficulty", () => {
    for (const bits of [0, 1, 8, 12, 16]) {
      const s = solvePow(`challenge-${bits}`, bits);
      expect(zeroBits(sha(`challenge-${bits}:${s}`))).toBeGreaterThanOrEqual(bits);
    }
  });

  it("rejects difficulties above 32 bits before hashing anything", () => {
    vi.mocked(createHash).mockClear();
    expect(() => solvePow("c", 33)).toThrow(/difficulty/);
    expect(createHash).not.toHaveBeenCalled();
    solvePow("c", 1);
    expect(createHash).toHaveBeenCalled();
    expect(() => solvePow("c", 300)).toThrow(/difficulty/);
    expect(() => solvePow("c", -1)).toThrow(/difficulty/);
  });
});

const ASSERTION = ["rla", "testassertion0001"].join("_");
const TOKEN = ["rlt", "testtoken00000001"].join("_");
const DIRECT = "postgresql://relytdb_owner:pw@h1.example.com/relytdb?sslmode=require";
const POOLED = "postgresql://relytdb_owner:pw@p1.example.com/relytdb?sslmode=require";
const EXPIRES = "2026-12-08T00:00:00.000Z";
const CLAIM_URL = "https://relyt.one/claim?code=ABCDE-FGHIJ";

let api: FakeApi;
let ctx: TestContext;
let challenges: number;
let claimed: boolean;

function agentApi(a: FakeApi) {
  challenges = 0;
  claimed = false;
  a.on("POST /agent/identity", (r) => {
    const b = r.body as Record<string, string>;
    if (!b.pow_solution) {
      challenges++;
      return {
        status: 400,
        body: { error: { code: "pow_required", message: "solve" }, pow_challenge: `ch${challenges}`, difficulty_bits: 10 },
      };
    }
    if (zeroBits(sha(`${b.pow_challenge}:${b.pow_solution}`)) < 10) {
      return { status: 400, body: { error: { code: "pow_invalid", message: "bad" } } };
    }
    return {
      status: 201,
      body: { identity_assertion: ASSERTION, project: { id: "obj-agent", branch_id: "br-1", expires_at: EXPIRES } },
    };
  });
  a.on("POST /agent/token", (r) => {
    const b = r.body as Record<string, string>;
    if (claimed) return { status: 401, body: { error: { code: "invalid_grant", message: "revoked" } } };
    if (b.grant_type !== "urn:ietf:params:oauth:grant-type:jwt-bearer" || b.assertion !== ASSERTION) {
      return { status: 400, body: { error: { code: "invalid_request", message: "bad" } } };
    }
    return { body: { access_token: TOKEN, token_type: "Bearer", expires_in: 900 } };
  });
  let credCalls = 0;
  a.on("GET /agent/projects/obj-agent/credentials", (r) => {
    if (r.headers.authorization !== `Bearer ${TOKEN}`) return { status: 401, body: { error: { code: "invalid_token" } } };
    return ++credCalls === 1
      ? { status: 202, body: { status: "provisioning", retry_after: 2 } }
      : { body: { database_url: DIRECT, database_url_pooled: POOLED, expires_at: EXPIRES, claim_state: "unclaimed" } };
  });
  a.on("POST /agent/projects/obj-agent/claim", {
    body: {
      verification_uri: "https://relyt.one/claim",
      verification_uri_complete: CLAIM_URL,
      user_code: "ABCDE-FGHIJ-KLMNO-PQRST",
      expires_in: 900,
      interval: 5,
    },
  });
}

beforeEach(async () => {
  api = await new FakeApi().start();
  agentApi(api);
  ctx = makeCtx();
  ctx.env.RELYT_API_URL = api.url;
});
afterEach(() => api.stop());

const agentStore = () => JSON.parse(readFileSync(join(ctx.env.RELYT_CONFIG_DIR as string, "agent.json"), "utf8"));

describe("new", () => {
  it("creates an identity, waits for credentials and writes .env", async () => {
    writeFileSync(join(ctx.cwd, ".env"), "KEEP=1\n");
    const r = await runCli(ctx, "new", "--region", "us-ca-01", "--json");
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out).toEqual({
      projectId: "obj-agent",
      branchId: "br-1",
      expiresAt: EXPIRES,
      file: join(ctx.cwd, ".env"),
      created: false,
      variables: ["DATABASE_URL", "DATABASE_URL_DIRECT", "RELYT_PROJECT_ID", "RELYT_CLAIM_URL", "RELYT_EXPIRES_AT"],
      databaseUrl: POOLED,
      databaseUrlDirect: DIRECT,
      claimUrl: CLAIM_URL,
      claimExpiresAt: expect.any(String),
    });
    expect(readFileSync(join(ctx.cwd, ".env"), "utf8")).toBe(
      `KEEP=1\nDATABASE_URL=${POOLED}\nDATABASE_URL_DIRECT=${DIRECT}\nRELYT_PROJECT_ID=obj-agent\n` +
        `RELYT_CLAIM_URL=${CLAIM_URL}\nRELYT_EXPIRES_AT=${EXPIRES}\n`,
    );
    expect(readFileSync(join(ctx.cwd, ".env"), "utf8")).not.toContain(ASSERTION);

    const ids = api.calls("POST /agent/identity");
    expect(ids).toHaveLength(2);
    expect(ids[0]?.body).toEqual({ type: "anonymous", capabilities: ["postgres"], source: "relyt-cli", region: "us-ca-01" });
    expect(ids[0]?.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(ids[1]?.headers["idempotency-key"]).toBe(ids[0]?.headers["idempotency-key"]);
    expect(ids.every((c) => c.headers["x-api-key"] === undefined)).toBe(true);
    expect(ctx.slept).toEqual([2000]);

    expect(agentStore().projects["obj-agent"]).toMatchObject({ assertion: ASSERTION, apiUrl: api.url, expiresAt: EXPIRES });
    if (process.platform !== "win32") {
      expect(statSync(join(ctx.env.RELYT_CONFIG_DIR as string, "agent.json")).mode & 0o777).toBe(0o600);
    }
  });

  it("creates .env with mode 0600", async () => {
    expect((await runCli(ctx, "new")).code).toBe(0);
    if (process.platform !== "win32") expect(statSync(join(ctx.cwd, ".env")).mode & 0o777).toBe(0o600);
  });

  it("does not replace an existing DATABASE_URL without --force", async () => {
    writeFileSync(join(ctx.cwd, ".env"), "DATABASE_URL=mine\n");
    const r = await runCli(ctx, "new", "--json");
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stderr).error.code).toBe("DATABASE_URL_EXISTS");
    expect(api.requests).toHaveLength(0);
    expect((await runCli(ctx, "new", "--force")).code).toBe(0);
  });

  it("requests a new challenge after pow_invalid", async () => {
    let n = 0;
    const orig = api;
    orig.on("POST /agent/identity", (r) => {
      const b = r.body as Record<string, string>;
      n++;
      if (!b.pow_solution) return { status: 400, body: { error: { code: "pow_required" }, pow_challenge: `c${n}`, difficulty_bits: 4 } };
      if (n === 2) return { status: 400, body: { error: { code: "pow_invalid", message: "expired" } } };
      return { status: 201, body: { identity_assertion: ASSERTION, project: { id: "obj-agent" } } };
    });
    expect((await runCli(ctx, "new")).code).toBe(0);
    expect(n).toBe(4);
  });

  it("stops on an excessive proof-of-work difficulty", async () => {
    api.on("POST /agent/identity", { status: 400, body: { error: { code: "pow_required" }, pow_challenge: "c", difficulty_bits: 40 } });
    const r = await runCli(ctx, "new", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr).error.code).toBe("POW_UNSUPPORTED");
  });

  it("checks the .env file before creating a database", async () => {
    const r = await runCli(ctx, "new", "--file", "no-such-dir/.env", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr).error.code).toBe("NOT_WRITABLE");
    expect(api.requests).toHaveLength(0);
  });

  it("reports a failed claim link as a JSON warning", async () => {
    api.on("POST /agent/projects/obj-agent/claim", { status: 502, body: { error: { code: "upstream_failed", message: "x" } } });
    const r = await runCli(ctx, "new", "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stderr.trim()).warning.code).toBe("CLAIM_LINK_FAILED");
    expect(JSON.parse(r.stdout).claimUrl).toBeNull();
  });

  it("explains rate limits with Retry-After", async () => {
    api.on("POST /agent/identity", {
      status: 429,
      headers: { "retry-after": "120" },
      body: { error: { code: "rate_limited", message: "slow down" } },
    });
    const r = await runCli(ctx, "new", "--json");
    expect(r.code).toBe(1);
    const err = JSON.parse(r.stderr).error;
    expect(err).toMatchObject({ code: "rate_limited", status: 429, retryAfter: 120 });
    expect(err.message).toContain("120 seconds");
  });

  it("explains paused creation and disabled deployments", async () => {
    api.on("POST /agent/identity", { status: 503, headers: { "retry-after": "30" }, body: { error: { code: "anonymous_disabled" } } });
    expect((await runCli(ctx, "new")).stderr).toContain("paused");
    api.on("POST /agent/identity", { status: 404, body: { error: { code: "not_enabled", message: "x" } } });
    expect((await runCli(ctx, "new")).stderr).toContain("not enabled");
  });
});

describe("claim", () => {
  beforeEach(async () => {
    await runCli(ctx, "new");
  });

  it("opens the link, polls with the claim code and forgets the identity", async () => {
    const states = ["pending", "accepted", "reconciled"];
    api.on("GET /agent/projects/obj-agent/claim", (r) =>
      r.headers["relyt-claim-code"] === "ABCDE-FGHIJ-KLMNO-PQRST"
        ? { body: { state: states.shift(), expires_at: EXPIRES } }
        : { status: 404, body: { error: { code: "claim_not_found" } } },
    );
    ctx.slept.length = 0;
    const r = await runCli(ctx, "claim", "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      projectId: "obj-agent",
      state: "reconciled",
      claimUrl: CLAIM_URL,
      userCode: "ABCDE-FGHIJ-KLMNO-PQRST",
    });
    expect(JSON.parse(r.stderr.trim())).toEqual({
      event: "claim_link",
      projectId: "obj-agent",
      claimUrl: CLAIM_URL,
      userCode: "ABCDE-FGHIJ-KLMNO-PQRST",
      expiresIn: 900,
    });
    expect(ctx.opened).toEqual([CLAIM_URL]);
    expect(ctx.slept).toEqual([5000, 5000, 5000]);
    expect(api.calls("GET /agent/projects/obj-agent/claim")).toHaveLength(3);
    expect(agentStore().projects).toEqual({});
  });

  it("prints next steps and honors --no-open", async () => {
    api.on("GET /agent/projects/obj-agent/claim", { body: { state: "reconciled" } });
    const r = await runCli(ctx, "claim", "--no-open", "--project", "obj-agent");
    expect(r.code).toBe(0);
    expect(ctx.opened).toEqual([]);
    expect(r.stdout).toContain("relyt login");
    expect(r.stdout).toContain("relyt env pull --yes");
  });

  it("fails when the code expires", async () => {
    api.on("GET /agent/projects/obj-agent/claim", { body: { state: "expired" } });
    const r = await runCli(ctx, "claim", "--no-open", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr.trim().split("\n").at(-1) as string).error.code).toBe("CLAIM_EXPIRED");
    expect(agentStore().projects["obj-agent"]).toBeDefined();
  });

  it("times out", async () => {
    api.on("GET /agent/projects/obj-agent/claim", { body: { state: "pending" } });
    const r = await runCli(ctx, "claim", "--no-open", "--timeout", "12s", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr.trim().split("\n").at(-1) as string).error.code).toBe("TIMEOUT");
  });

  it("reports an already claimed project", async () => {
    claimed = true;
    const r = await runCli(ctx, "claim", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr).error.code).toBe("project_claimed");
    expect(agentStore().projects).toEqual({});
  });

  it("forgets the identity on 409 project_claimed", async () => {
    api.on("POST /agent/token", { status: 409, body: { error: { code: "project_claimed", message: "claimed" } } });
    const r = await runCli(ctx, "claim", "--json");
    expect(JSON.parse(r.stderr).error.code).toBe("project_claimed");
    expect(agentStore().projects).toEqual({});
  });

  it("keeps the identity when a 401 comes from another --api-url", async () => {
    const other = await new FakeApi().start();
    try {
      other.on("POST /agent/token", { status: 401, body: { error: { code: "invalid_grant", message: "unknown" } } });
      let r = await runCli(ctx, "claim", "--api-url", other.url, "--json");
      expect(r.code).toBe(1);
      const err = JSON.parse(r.stderr).error;
      expect(err.code).toBe("invalid_grant");
      expect(err.hint).toContain(api.url);
      expect(agentStore().projects["obj-agent"]).toBeDefined();
      writeFileSync(join(ctx.cwd, ".env"), "RELYT_PROJECT_ID=obj-agent\n");
      r = await runCli(ctx, "env", "pull", "--api-url", other.url, "--json");
      expect(r.code).toBe(1);
      expect(agentStore().projects["obj-agent"]).toBeDefined();
    } finally {
      await other.stop();
    }
  });

  it("refuses a saved identity with a non-https API URL", async () => {
    const path = join(ctx.env.RELYT_CONFIG_DIR as string, "agent.json");
    const store = JSON.parse(readFileSync(path, "utf8"));
    store.projects["obj-agent"].apiUrl = "http://api.example.com/api/v1";
    writeFileSync(path, JSON.stringify(store));
    const r = await runCli(ctx, "claim", "--json");
    expect(JSON.parse(r.stderr).error.code).toBe("INVALID_API_URL");
    expect(api.calls("POST /agent/token")).toHaveLength(1); // only the one from `new`
  });

  it("needs an identity", async () => {
    const r = await runCli(ctx, "claim", "--project", "obj-other", "--json");
    expect(r.code).toBe(1);
    expect(JSON.parse(r.stderr).error.code).toBe("NO_AGENT_IDENTITY");
  });
});

describe("env pull for an unclaimed database", () => {
  beforeEach(async () => {
    await runCli(ctx, "new");
    writeFileSync(join(ctx.cwd, ".env"), `RELYT_PROJECT_ID=obj-agent\nDATABASE_URL=stale\nOTHER=1\n`);
  });

  it("uses the agent credentials without an API key or --yes", async () => {
    const r = await runCli(ctx, "env", "pull", "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      mode: "agent",
      file: join(ctx.cwd, ".env"),
      created: false,
      projectId: "obj-agent",
      pooled: true,
      variables: ["DATABASE_URL", "DATABASE_URL_DIRECT"],
      expiresAt: EXPIRES,
    });
    expect(readFileSync(join(ctx.cwd, ".env"), "utf8")).toBe(
      `RELYT_PROJECT_ID=obj-agent\nDATABASE_URL=${POOLED}\nOTHER=1\nDATABASE_URL_DIRECT=${DIRECT}\n`,
    );
    expect(api.requests.some((r) => r.path.startsWith("/roles/"))).toBe(false);
  });

  it("after the claim, tells the user to log in when there is no API key", async () => {
    claimed = true;
    const r = await runCli(ctx, "env", "pull", "--json");
    expect(r.code).toBe(1);
    const err = JSON.parse(r.stderr).error;
    expect(err.code).toBe("project_claimed");
    expect(err.hint).toContain("relyt login");
    expect(existsSync(join(ctx.env.RELYT_CONFIG_DIR as string, "agent.json"))).toBe(true);
    expect(agentStore().projects).toEqual({});
  });

  it("after the claim, falls back to the API-key flow", async () => {
    claimed = true;
    ctx.env.RELYT_API_KEY = API_KEY;
    api.on("GET /organizations", { body: [ORG] });
    api.on("GET /projects/obj-agent/computes", {
      body: [{ id: "relyt-c1", status: "READY", computeType: "primary", host: "h2.example.com", poolerHost: null }],
    });
    api.on("PUT /roles/relytdb_owner/change-password", { body: { success: true } });
    expect((await runCli(ctx, "env", "pull")).code).toBe(2); // rotation needs --yes
    // The identity was forgotten by the previous run; restore it to see the notice.
    claimed = false;
    expect((await runCli(ctx, "new", "--file", "other.env")).code).toBe(0);
    claimed = true;
    const r = await runCli(ctx, "env", "pull", "--yes", "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stderr.trim()).warning.code).toBe("PROJECT_CLAIMED");
    expect(JSON.parse(r.stdout)).toMatchObject({ mode: "api-key", projectId: "obj-agent", pooled: false });
    expect(readFileSync(join(ctx.cwd, ".env"), "utf8")).toContain("@h2.example.com/relytdb");
  });
});
