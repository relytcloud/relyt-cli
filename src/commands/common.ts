import { resolve } from "node:path";
import { ApiClient, enc, type Compute, type Organization, type Project } from "../api/client.js";
import { bool, str, type OptionDef, type OptionValues } from "../command.js";
import { isAllowedApiUrl, resolveApiKey, resolveApiUrl } from "../config.js";
import type { Context } from "../context.js";
import { readDotenv } from "../dotenv.js";
import { CliError, UsageError } from "../errors.js";
import { eprintln } from "../output.js";

export const POLL_INTERVAL_MS = 3000;
export const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

export const OPT = {
  org: { type: "string", value: "id", description: "Organization id (org-...); needed when you belong to several" },
  project: { type: "string", value: "id", description: "Project id (obj-...)" },
  role: { type: "string", value: "name", description: "Postgres role (default: relytdb_owner)" },
  database: { type: "string", value: "name", description: "Database name (default: relytdb)" },
  file: { type: "string", value: "path", description: "The .env file (default: .env)" },
  yes: { type: "boolean", short: "y", description: "Confirm the password rotation without asking" },
  timeout: { type: "string", value: "duration", description: "How long to wait, e.g. 600s or 10m (default: 10m)" },
  region: { type: "string", value: "id", description: "Region id from the API, e.g. us-ca-01" },
} satisfies Record<string, OptionDef>;

export const isJson = (values: OptionValues) => bool(values, "json");

/** Whether we may ask the user questions. */
export const interactive = (ctx: Context, values: OptionValues) => ctx.stdinIsTTY && ctx.stdoutIsTTY && !isJson(values);

export function apiUrl(ctx: Context, values: OptionValues): string {
  const url = resolveApiUrl(ctx, str(values, "api-url"));
  if (!isAllowedApiUrl(url)) {
    throw new UsageError(`Invalid API URL: ${url}`, {
      code: "INVALID_API_URL",
      hint: "Use an https:// URL (plain http is only allowed for localhost and 127.0.0.1).",
    });
  }
  return url;
}

export function notLoggedIn(): CliError {
  return new CliError("Not logged in", {
    code: "NOT_LOGGED_IN",
    hint: "Run `relyt login --api-key <key>` (create a key in the Relyt console) or set RELYT_API_KEY.",
  });
}

/** An API client authenticated with the user's API key. */
export function authedClient(ctx: Context, values: OptionValues): ApiClient {
  const url = apiUrl(ctx, values);
  const key = resolveApiKey(ctx);
  if (!key) throw notLoggedIn();
  return new ApiClient(ctx, url, key.key);
}

/** "90", "90s", "10m", "1h" -> milliseconds. */
export function parseDuration(value: string | undefined, fallbackMs: number): number {
  if (value === undefined) return fallbackMs;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/.exec(value.trim());
  if (!m) throw new UsageError(`Invalid duration "${value}"`, { hint: "Use seconds (600 or 600s), minutes (10m) or hours (1h)." });
  const n = Number(m[1]);
  const unit = m[2] ?? "s";
  return Math.round(n * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[unit]!);
}

export async function resolveOrgId(api: ApiClient, values: OptionValues): Promise<string> {
  const flag = str(values, "org");
  if (flag) return flag;
  const orgs = await api.get<Organization[]>("/organizations");
  if (orgs.length === 1 && orgs[0]?.id) return orgs[0].id;
  if (orgs.length === 0) throw new CliError("Your account has no organization", { code: "NO_ORGANIZATION" });
  throw new UsageError("You belong to several organizations; pass --org <id>", {
    code: "ORG_REQUIRED",
    hint: "Organizations:\n" + orgs.map((o) => `  ${o.id}  ${o.name ?? ""}`).join("\n"),
  });
}

export function envFilePath(ctx: Context, values: OptionValues): string {
  return resolve(ctx.cwd, str(values, "file") ?? ".env");
}

/** --project, else RELYT_PROJECT_ID from the .env file, else undefined. */
export function projectIdFromFlagOrEnv(ctx: Context, values: OptionValues): string | undefined {
  return str(values, "project") ?? readDotenv(envFilePath(ctx, values))?.get("RELYT_PROJECT_ID") ?? undefined;
}

/** --project, RELYT_PROJECT_ID in the .env file, or the only project of the organization. */
export async function resolveProjectId(ctx: Context, api: ApiClient, values: OptionValues): Promise<string> {
  const known = projectIdFromFlagOrEnv(ctx, values);
  if (known) return known;
  const orgId = await resolveOrgId(api, values);
  const projects = await api.get<Project[]>("/projects", { query: { orgId } });
  if (projects.length === 1 && projects[0]?.id) return projects[0].id;
  if (projects.length === 0) {
    throw new CliError("The organization has no project", {
      code: "NO_PROJECT",
      hint: "Create one with `relyt projects create --name <name>`.",
    });
  }
  throw new UsageError("The organization has several projects; pass --project <id>", {
    code: "PROJECT_REQUIRED",
    hint: "Projects:\n" + projects.map((p) => `  ${p.id}  ${p.name ?? ""}`).join("\n"),
  });
}

/** The primary compute of the project's primary branch. */
export async function primaryCompute(api: ApiClient, projectId: string): Promise<Compute | undefined> {
  const computes = await api.get<Compute[]>(`/projects/${enc(projectId)}/computes`);
  const primaries = computes.filter((c) => c.computeType === "primary" || c.computeType === undefined);
  if (primaries.length <= 1) return primaries[0] ?? computes[0];
  const project = await api.get<Project>(`/projects/${enc(projectId)}`);
  const branch = project.branches?.find((b) => b.isPrimary);
  const ids = new Set((branch?.computes ?? []).map((c) => c.id));
  return primaries.find((c) => ids.has(c.id)) ?? primaries[primaries.length - 1];
}

/** Poll the project's computes until the primary one is READY with a host. */
export async function waitForCompute(
  ctx: Context,
  api: ApiClient,
  projectId: string,
  opts: { timeoutMs: number; quiet: boolean },
): Promise<Compute> {
  const deadline = ctx.now() + opts.timeoutMs;
  let last: string | undefined;
  for (;;) {
    const c = await primaryCompute(api, projectId);
    if (c && c.status === "READY" && c.host) return c;
    const status = c?.status ?? "not created yet";
    if (!opts.quiet && status !== last) eprintln(ctx, `Compute${c?.id ? ` ${c.id}` : ""} is ${status}; waiting...`);
    last = status;
    if (ctx.now() + POLL_INTERVAL_MS > deadline) {
      throw new CliError(`Timed out waiting for the compute to be READY (last status: ${status})`, {
        code: "TIMEOUT",
        hint: "Run the command again later, or raise --timeout.",
      });
    }
    await ctx.sleep(POLL_INTERVAL_MS);
  }
}
