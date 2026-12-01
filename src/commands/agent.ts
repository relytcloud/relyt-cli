import {
  createClaim,
  createIdentity,
  exchangeToken,
  explainAgentError,
  fetchCredentials,
  isClaimedError,
  removeIdentity,
  saveIdentity,
  wrongDeploymentError,
  type ClaimCode,
} from "../agent.js";
import { ApiClient, enc } from "../api/client.js";
import { bool, str, type Command, type OptionValues } from "../command.js";
import { isAllowedApiUrl, readAgentStore, resolveApiKey, type AgentIdentity } from "../config.js";
import type { Context } from "../context.js";
import { readDotenv, writeDatabaseUrls, writeDotenv } from "../dotenv.js";
import { CliError, UsageError } from "../errors.js";
import { eprintln, printJson, println, warn } from "../output.js";
import { assertWritable } from "../fsutil.js";
import { DEFAULT_DATABASE, DEFAULT_ROLE } from "../password.js";
import { apiUrl, DEFAULT_TIMEOUT_MS, envFilePath, isJson, OPT, parseDuration, projectIdFromFlagOrEnv } from "./common.js";

const NEXT_AFTER_CLAIM = "Next: run `relyt login`, then `relyt env pull --yes` to get a working connection string.";

/** API client for an agent identity: --api-url if given, else the deployment the identity was created on. */
function agentClient(ctx: Context, values: OptionValues, identity: AgentIdentity): ApiClient {
  if (str(values, "api-url")) return new ApiClient(ctx, apiUrl(ctx, values));
  if (!isAllowedApiUrl(identity.apiUrl)) {
    throw new CliError(`The saved identity points to an invalid API URL: ${identity.apiUrl}`, { code: "INVALID_API_URL" });
  }
  return new ApiClient(ctx, identity.apiUrl);
}

async function withAgentErrors<T>(api: ApiClient, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw explainAgentError(err, api.baseUrl);
  }
}

export const newCommand: Command = {
  name: "new",
  summary: "Create a temporary Postgres database without an account",
  usage: "[--region <id>] [--file .env]",
  description: [
    "Creates an anonymous database for an AI agent or a quick experiment: no sign-up and no API key.",
    "It expires unless a person claims it into their organization (see `relyt claim`).",
    "Writes DATABASE_URL (pooled when available), DATABASE_URL_DIRECT, RELYT_PROJECT_ID,",
    "RELYT_CLAIM_URL and RELYT_EXPIRES_AT to the .env file; other lines are kept. The claim link in",
    "RELYT_CLAIM_URL is valid for about 15 minutes; `relyt claim` makes a new one. The identity that",
    "owns the database is saved in agent.json in the config directory (never in .env).",
    "An existing DATABASE_URL in the file is only replaced with --force.",
  ].join("\n"),
  options: {
    region: OPT.region,
    file: OPT.file,
    source: { type: "string", value: "name", description: "Client name reported to the API (default: relyt-cli)" },
    timeout: { ...OPT.timeout, description: "How long to wait for the database (default: 10m)" },
    force: { type: "boolean", description: "Replace an existing DATABASE_URL in the .env file" },
  },
  async run(ctx, { values }) {
    const json = isJson(values);
    const path = envFilePath(ctx, values);
    const timeoutMs = parseDuration(str(values, "timeout"), DEFAULT_TIMEOUT_MS);
    const existing = readDotenv(path);
    if (existing?.get("DATABASE_URL") && !bool(values, "force")) {
      throw new UsageError(`${path} already has a DATABASE_URL`, {
        code: "DATABASE_URL_EXISTS",
        hint: "Pass --force to replace it, or --file to write another file.",
      });
    }
    assertWritable(path); // before creating a database we could not record
    const source = str(values, "source") ?? "relyt-cli";
    const url = apiUrl(ctx, values);
    const api = new ApiClient(ctx, url);
    const body: Record<string, unknown> = { type: "anonymous", capabilities: ["postgres"], source };
    const region = str(values, "region");
    if (region) body.region = region;

    const created = await withAgentErrors(api, () =>
      createIdentity(api, body, (bits) => {
        if (!json) eprintln(ctx, `Solving the proof-of-work challenge (${bits} bits)...`);
      }),
    );
    const projectId = created.project.id;
    saveIdentity(ctx, projectId, {
      assertion: created.identity_assertion,
      apiUrl: url,
      createdAt: new Date(ctx.now()).toISOString(),
      expiresAt: created.project.expires_at,
    });

    const token = await withAgentErrors(api, () => exchangeToken(api, created.identity_assertion));
    const creds = await withAgentErrors(api, () =>
      fetchCredentials(ctx, api, projectId, token, timeoutMs, (s) => {
        if (!json) eprintln(ctx, `Database is starting; checking again in ${s}s...`);
      }),
    );
    let claim: ClaimCode | undefined;
    try {
      claim = await createClaim(api, projectId, token);
    } catch (err) {
      warn(ctx, json, `Warning: could not create a claim link (${err instanceof Error ? err.message : String(err)}).`, {
        code: "CLAIM_LINK_FAILED",
      });
    }
    const expiresAt = creds.expires_at ?? created.project.expires_at ?? "";
    const claimUrl = claim?.verification_uri_complete ?? claim?.verification_uri ?? "";
    const updates: Array<[string, string]> = [
      ["DATABASE_URL", creds.database_url_pooled || creds.database_url],
      ["DATABASE_URL_DIRECT", creds.database_url],
      ["RELYT_PROJECT_ID", projectId],
      ["RELYT_CLAIM_URL", claimUrl],
      ["RELYT_EXPIRES_AT", expiresAt],
    ];
    let fileCreated: boolean;
    try {
      fileCreated = writeDotenv(path, updates).created;
    } catch (err) {
      throw new CliError(`Created project ${projectId}, but could not write ${path}: ${err instanceof Error ? err.message : String(err)}`, {
        code: "ENV_WRITE_FAILED",
        hint: `Its identity is saved; run \`relyt env pull --project ${projectId} --file <path>\` to write the connection strings.`,
      });
    }
    const claimExpiresAt =
      claim?.expires_in !== undefined ? new Date(ctx.now() + claim.expires_in * 1000).toISOString() : null;

    if (json) {
      printJson(ctx, {
        projectId,
        branchId: created.project.branch_id ?? null,
        expiresAt: expiresAt || null,
        file: path,
        created: fileCreated,
        variables: updates.map(([k]) => k),
        databaseUrl: creds.database_url_pooled || creds.database_url,
        databaseUrlDirect: creds.database_url,
        claimUrl: claimUrl || null,
        claimExpiresAt,
      });
      return;
    }
    println(ctx, `Created a Postgres database (project ${projectId})${expiresAt ? `; it expires at ${expiresAt}` : ""}.`);
    println(ctx, `${fileCreated ? "Created" : "Updated"} ${path}: ${updates.map(([k]) => k).join(", ")}`);
    println(ctx, "");
    if (claimUrl) {
      println(ctx, "To keep it, claim it into your Relyt organization (link valid for about 15 minutes):");
      println(ctx, `  ${claimUrl}`);
      println(ctx, "Or run `relyt claim` later for a new link.");
    } else println(ctx, "To keep it, run `relyt claim`.");
  },
};

function resolveAgentProject(ctx: Context, values: OptionValues): { projectId: string; identity: AgentIdentity } {
  const store = readAgentStore(ctx);
  const ids = Object.keys(store.projects);
  const projectId = projectIdFromFlagOrEnv(ctx, values) ?? (ids.length === 1 ? ids[0] : undefined);
  if (!projectId) {
    if (!ids.length) {
      throw new CliError("No unclaimed database on this machine", {
        code: "NO_AGENT_IDENTITY",
        hint: "Create one with `relyt new`.",
      });
    }
    throw new UsageError("Several unclaimed databases; pass --project <id>", {
      code: "PROJECT_REQUIRED",
      hint: "Projects:\n" + ids.map((id) => `  ${id}`).join("\n"),
    });
  }
  const identity = store.projects[projectId];
  if (!identity) {
    throw new CliError(`No agent identity for project ${projectId} on this machine`, {
      code: "NO_AGENT_IDENTITY",
      hint: "Only databases created with `relyt new` on this machine can be claimed from here.",
    });
  }
  return { projectId, identity };
}

export const claim: Command = {
  name: "claim",
  summary: "Claim a database created with `relyt new` into your organization",
  usage: "[--project <id>] [--no-open] [--timeout <duration>]",
  description: [
    "Creates a one-time claim link, opens it in the browser and waits until you have confirmed the",
    "claim in the Relyt console. Afterwards the database no longer expires and belongs to the",
    "organization you chose; the local agent identity is removed. The owner password is rotated by the",
    "claim, so then run `relyt login` and `relyt env pull --yes`.",
    "The project defaults to RELYT_PROJECT_ID in ./.env, else the only unclaimed database.",
  ].join("\n"),
  options: {
    project: OPT.project,
    file: OPT.file,
    "no-open": { type: "boolean", description: "Do not open the browser" },
    timeout: { ...OPT.timeout, description: "How long to wait for the claim (default: until the link expires)" },
  },
  async run(ctx, { values }) {
    const json = isJson(values);
    const { projectId, identity } = resolveAgentProject(ctx, values);
    const api = agentClient(ctx, values, identity);
    let token: string;
    try {
      token = await withAgentErrors(api, () => exchangeToken(api, identity.assertion));
    } catch (err) {
      if (isClaimedError(err, api.baseUrl, identity.apiUrl)) {
        removeIdentity(ctx, projectId);
        throw new CliError(`Project ${projectId} has already been claimed`, { code: "project_claimed", hint: NEXT_AFTER_CLAIM });
      }
      if (err instanceof CliError && err.status === 410 && api.baseUrl === identity.apiUrl) removeIdentity(ctx, projectId);
      throw wrongDeploymentError(err, api.baseUrl, identity.apiUrl);
    }
    const code = await withAgentErrors(api, () => createClaim(api, projectId, token));
    const link = code.verification_uri_complete ?? code.verification_uri ?? "";
    const expiresInMs = (code.expires_in ?? 900) * 1000;
    const timeoutMs = parseDuration(str(values, "timeout"), expiresInMs);
    const intervalMs = Math.max(1, code.interval ?? 5) * 1000;

    if (json) {
      // stderr stays machine-readable: one JSON line per event.
      eprintln(ctx, JSON.stringify({ event: "claim_link", projectId, claimUrl: link, userCode: code.user_code, expiresIn: expiresInMs / 1000 }));
    } else {
      eprintln(ctx, `Open this link to claim project ${projectId}:`);
      eprintln(ctx, `  ${link}`);
      eprintln(ctx, `Claim code: ${code.user_code} (valid for ${Math.round(expiresInMs / 60000)} minutes)`);
    }
    if (!bool(values, "no-open") && link) ctx.openUrl(link);
    if (!json) eprintln(ctx, "Waiting for the claim to be confirmed... (Ctrl+C to stop; the link stays valid)");

    const deadline = ctx.now() + timeoutMs;
    let state = "pending";
    for (;;) {
      if (ctx.now() + intervalMs > deadline) {
        throw new CliError("Timed out waiting for the claim", {
          code: "TIMEOUT",
          hint: `The link may still work until it expires: ${link}`,
        });
      }
      await ctx.sleep(intervalMs);
      try {
        const res = await api.request<{ state?: string }>("GET", `/agent/projects/${enc(projectId)}/claim`, {
          headers: { "relyt-claim-code": code.user_code },
        });
        state = res.data?.state ?? "pending";
      } catch (err) {
        if (err instanceof CliError && err.code === "project_claimed") state = "reconciled";
        else throw explainAgentError(err, api.baseUrl);
      }
      if (state === "reconciled") break;
      if (state === "expired") {
        throw new CliError("The claim link expired or was replaced", {
          code: "CLAIM_EXPIRED",
          hint: "Run `relyt claim` again for a new link.",
        });
      }
    }
    removeIdentity(ctx, projectId);
    if (json) {
      printJson(ctx, { projectId, state, claimUrl: link, userCode: code.user_code });
      return;
    }
    println(ctx, `Project ${projectId} is now part of your organization.`);
    println(ctx, NEXT_AFTER_CLAIM);
  },
};

/** `env pull` for a database created with `relyt new`: agent credentials, no rotation, no API key. */
export async function agentEnvPull(ctx: Context, values: OptionValues): Promise<boolean> {
  const projectId = projectIdFromFlagOrEnv(ctx, values);
  if (!projectId) return false;
  const identity = readAgentStore(ctx).projects[projectId];
  if (!identity) return false;
  const api = agentClient(ctx, values, identity);
  let token: string;
  try {
    token = await withAgentErrors(api, () => exchangeToken(api, identity.assertion));
  } catch (err) {
    if (!isClaimedError(err, api.baseUrl, identity.apiUrl)) throw wrongDeploymentError(err, api.baseUrl, identity.apiUrl);
    removeIdentity(ctx, projectId);
    if (!resolveApiKey(ctx)) {
      throw new CliError(`Project ${projectId} has been claimed`, { code: "project_claimed", hint: NEXT_AFTER_CLAIM });
    }
    warn(ctx, isJson(values), `Project ${projectId} has been claimed; using your API key.`, { code: "PROJECT_CLAIMED" });
    return false;
  }
  const role = str(values, "role");
  const database = str(values, "database");
  if ((role && role !== DEFAULT_ROLE) || (database && database !== DEFAULT_DATABASE)) {
    throw new UsageError("--role and --database are not available for an unclaimed database");
  }
  const json = isJson(values);
  const creds = await withAgentErrors(api, () =>
    fetchCredentials(ctx, api, projectId, token, DEFAULT_TIMEOUT_MS, (s) => {
      if (!json) eprintln(ctx, `Database is starting; checking again in ${s}s...`);
    }),
  );
  const path = envFilePath(ctx, values);
  const { created } = writeDatabaseUrls(path, creds.database_url, creds.database_url_pooled);
  const variables = ["DATABASE_URL", "DATABASE_URL_DIRECT"];
  if (json) {
    printJson(ctx, {
      mode: "agent",
      file: path,
      created,
      projectId,
      pooled: Boolean(creds.database_url_pooled),
      variables,
      expiresAt: creds.expires_at ?? null,
    });
  } else {
    println(ctx, `${created ? "Created" : "Updated"} ${path}: ${variables.join(", ")} (unclaimed database, no password change)`);
  }
  return true;
}
