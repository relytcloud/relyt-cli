import { type ApiClient, type Compute, enc } from "../api/client.js";
import { bool, str, type Command, type OptionValues } from "../command.js";
import type { Context } from "../context.js";
import { writeDotenv } from "../dotenv.js";
import { CliError, UsageError } from "../errors.js";
import { assertWritable } from "../fsutil.js";
import { eprintln, printJson, println, warn } from "../output.js";
import { connectionString, DEFAULT_DATABASE, DEFAULT_ROLE, generatePassword } from "../password.js";
import { authedClient, envFilePath, interactive, isJson, OPT, primaryCompute, resolveProjectId } from "./common.js";

const ROTATION_NOTE =
  "This sets a new password for the role: anything still using the old password (apps, .env files,\n" +
  "other machines) can no longer sign in. The API cannot read existing passwords back.";

function rotationRequired(): UsageError {
  return new UsageError("Pass --yes to confirm that the role password will be rotated", {
    code: "CONFIRMATION_REQUIRED",
    hint: ROTATION_NOTE,
  });
}

export interface RotatedCredentials {
  projectId: string;
  compute: Compute;
  role: string;
  database: string;
  direct: string;
  pooled: string | null;
}

export interface RotateOptions {
  /** Fail before rotating when the compute has no pooler host. */
  requirePooler?: boolean;
  /** Checks that must pass before the password is changed (for example: the .env file is writable). */
  preflight?: () => void;
}

/**
 * Resolve the project's primary compute, set a new password for the role and build its URLs.
 * Everything that can fail without the API (flags, pooler, output file) is checked before the change.
 */
export async function rotateCredentials(
  ctx: Context,
  api: ApiClient,
  values: OptionValues,
  opts: RotateOptions = {},
): Promise<RotatedCredentials> {
  const yes = bool(values, "yes");
  if (!yes && !interactive(ctx, values)) throw rotationRequired();
  opts.preflight?.();
  const role = str(values, "role") ?? DEFAULT_ROLE;
  const database = str(values, "database") ?? DEFAULT_DATABASE;
  if (!role) throw new UsageError("--role must not be empty");
  if (!database) throw new UsageError("--database must not be empty");

  const projectId = await resolveProjectId(ctx, api, values);
  const compute = await primaryCompute(api, projectId);
  if (!compute?.id) throw new CliError(`Project ${projectId} has no compute`, { code: "NO_COMPUTE" });
  if (!compute.host) {
    throw new CliError(`The compute of project ${projectId} is not ready (status: ${compute.status ?? "unknown"})`, {
      code: "COMPUTE_NOT_READY",
      hint: "Wait until it is READY and run the command again.",
    });
  }
  if (opts.requirePooler && !compute.poolerHost) {
    throw new CliError("This compute has no connection pooler host; run again without --pooled", { code: "NO_POOLER" });
  }
  if (!yes) {
    eprintln(ctx, ROTATION_NOTE);
    const answer = await ctx.prompt(`Set a new password for role ${role} on project ${projectId}? [y/N] `);
    if (!/^y(es)?$/i.test(answer.trim())) throw rotationRequired();
  }

  opts.preflight?.();
  const password = generatePassword();
  await api.request("PUT", `/roles/${enc(role)}/change-password`, {
    body: { computeSlug: compute.id, newPassword: password },
  });
  const direct = connectionString({ role, password, host: compute.host, database });
  const pooled = compute.poolerHost
    ? connectionString({ role, password, host: compute.poolerHost, database })
    : null;
  return { projectId, compute, role, database, direct, pooled };
}

const rotationOptions = {
  project: OPT.project,
  org: OPT.org,
  role: OPT.role,
  database: OPT.database,
  yes: OPT.yes,
};

export const connectionStringCommand: Command = {
  name: "connection-string",
  summary: "Rotate a role password and print a connection string",
  usage: "[--project <id>] [--pooled] --yes",
  description: [
    "Sets a new random password for the role on the project's primary compute and prints",
    "postgresql://<role>:<password>@<host>/<database>?sslmode=require on stdout.",
    "WARNING: the previous password stops working. Requires --yes (or a y answer on a terminal).",
    "The project defaults to RELYT_PROJECT_ID in ./.env, else the only project of the organization.",
  ].join("\n"),
  options: { ...rotationOptions, pooled: { type: "boolean", description: "Use the connection pooler host" } },
  async run(ctx, { values }) {
    const api = authedClient(ctx, values);
    const pooledWanted = bool(values, "pooled");
    const r = await rotateCredentials(ctx, api, values, { requirePooler: pooledWanted });
    const url = pooledWanted ? (r.pooled as string) : r.direct;
    if (isJson(values)) {
      printJson(ctx, {
        projectId: r.projectId,
        computeId: r.compute.id,
        role: r.role,
        database: r.database,
        pooled: pooledWanted,
        connectionString: url,
      });
      return;
    }
    eprintln(ctx, `Password for role ${r.role} rotated on compute ${r.compute.id}.`);
    println(ctx, url);
  },
};

/** Write DATABASE_URL (pooled when available) and DATABASE_URL_DIRECT to the .env file. */
export function writeDatabaseUrls(path: string, direct: string, pooled: string | null | undefined) {
  return writeDotenv(path, [
    ["DATABASE_URL", pooled || direct],
    ["DATABASE_URL_DIRECT", direct],
  ]);
}

/** Write the URLs after the password was changed; if that fails, print them so the password is not lost. */
function writeAfterRotation(ctx: Context, json: boolean, path: string, r: RotatedCredentials): boolean {
  try {
    return writeDatabaseUrls(path, r.direct, r.pooled).created;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const values = { DATABASE_URL: r.pooled || r.direct, DATABASE_URL_DIRECT: r.direct };
    warn(
      ctx,
      json,
      `The password for role ${r.role} was changed, but ${path} could not be written (${reason}).\n` +
        "Save the new connection strings now; they are not shown again:\n" +
        Object.entries(values).map(([k, v]) => `${k}=${v}`).join("\n"),
      { code: "ENV_WRITE_FAILED", values },
    );
    throw new CliError(`Could not write ${path}: ${reason}`, { code: "ENV_WRITE_FAILED" });
  }
}

export interface EnvPullHooks {
  /** Tried first; returns true when it handled the command (agent projects, added in a later version). */
  before?: (ctx: Context, values: OptionValues) => Promise<boolean>;
}

export const envPullHooks: EnvPullHooks = {};

export const envPull: Command = {
  name: "env pull",
  summary: "Rotate a role password and write DATABASE_URL to .env",
  usage: "[--project <id>] [--file .env] --yes",
  description: [
    "Sets a new random password for the role and writes DATABASE_URL (through the pooler when the",
    "compute has one) and DATABASE_URL_DIRECT to the .env file. Other lines are kept; a new file is",
    "created readable only by you. WARNING: the previous password stops working. Requires --yes.",
    "The project defaults to RELYT_PROJECT_ID in the .env file, else the only project.",
  ].join("\n"),
  options: { ...rotationOptions, file: OPT.file },
  async run(ctx, { values }) {
    if (envPullHooks.before && (await envPullHooks.before(ctx, values))) return;
    const api = authedClient(ctx, values);
    const path = envFilePath(ctx, values);
    const r = await rotateCredentials(ctx, api, values, { preflight: () => assertWritable(path) });
    const created = writeAfterRotation(ctx, isJson(values), path, r);
    const variables = ["DATABASE_URL", "DATABASE_URL_DIRECT"];
    if (isJson(values)) {
      printJson(ctx, {
        mode: "api-key",
        file: path,
        created,
        projectId: r.projectId,
        computeId: r.compute.id,
        role: r.role,
        database: r.database,
        pooled: r.pooled !== null,
        variables,
      });
      return;
    }
    eprintln(ctx, `Password for role ${r.role} rotated on compute ${r.compute.id}.`);
    println(ctx, `${created ? "Created" : "Updated"} ${path}: ${variables.join(", ")}`);
  },
};
