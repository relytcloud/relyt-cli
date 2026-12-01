import { enc, type CreatedProject, type Project, type Region } from "../api/client.js";
import { bool, str, type Command } from "../command.js";
import { CliError, UsageError } from "../errors.js";
import { eprintln, printJson, println, table, warn } from "../output.js";
import { connectionString, DEFAULT_DATABASE, DEFAULT_ROLE, generatePassword } from "../password.js";
import {
  authedClient,
  DEFAULT_TIMEOUT_MS,
  isJson,
  OPT,
  parseDuration,
  POLL_INTERVAL_MS,
  primaryCompute,
  resolveOrgId,
  waitForCompute,
} from "./common.js";

export const projectsList: Command = {
  name: "projects list",
  summary: "List the projects of an organization",
  description: "With --json, prints the GET /projects response array unchanged.",
  options: { org: OPT.org },
  async run(ctx, { values }) {
    const api = authedClient(ctx, values);
    const orgId = await resolveOrgId(api, values);
    const projects = await api.get<Project[]>("/projects", { query: { orgId } });
    if (isJson(values)) {
      printJson(ctx, projects);
      return;
    }
    if (!projects.length) {
      println(ctx, "No projects. Create one with `relyt projects create --name <name>`.");
      return;
    }
    println(
      ctx,
      table(
        ["ID", "NAME", "REGION", "STATUS", "CREATED"],
        // Only strings are shown: some deployments have returned non-string timestamps.
        projects.map((p) => [p.id, p.name, p.region, p.status, p.createdAt].map((v) => (typeof v === "string" ? v : ""))),
      ),
    );
  },
};

export const projectsCreate: Command = {
  name: "projects create",
  summary: "Create a project and print its connection string",
  usage: "--name <name> [options]",
  description: [
    "Generates a strong password for the relytdb_owner role locally, creates the project and prints",
    "postgresql://relytdb_owner:<password>@<host>/relytdb?sslmode=require. The password is shown only",
    "once. The compute starts asynchronously: with --wait the command polls until it is READY.",
    "Without --region the first region offered by the API is used.",
  ].join("\n"),
  options: {
    name: { type: "string", value: "name", description: "Project name (required)" },
    region: OPT.region,
    org: OPT.org,
    wait: { type: "boolean", description: "Wait until the compute is READY" },
    timeout: OPT.timeout,
  },
  async run(ctx, { values }) {
    const name = str(values, "name");
    if (!name) throw new UsageError("--name is required");
    const json = isJson(values);
    const timeoutMs = parseDuration(str(values, "timeout"), DEFAULT_TIMEOUT_MS);
    const api = authedClient(ctx, values);
    const orgId = await resolveOrgId(api, values);
    let region = str(values, "region");
    if (!region) {
      const regions = await api.get<Region[]>("/regions");
      region = regions[0]?.id;
      if (!region) throw new CliError("The API offers no region", { code: "NO_REGION" });
      if (!json) eprintln(ctx, `Using region ${region} (pass --region to choose another).`);
    }

    const password = generatePassword();
    const body = { name, orgId, region, password };
    const deadline = ctx.now() + timeoutMs;
    let res = await api.request<CreatedProject>("POST", "/projects", { body });
    while (res.status === 202) {
      if (ctx.now() + POLL_INTERVAL_MS > deadline) {
        throw new CliError("Timed out waiting for the project to be created", { code: "TIMEOUT" });
      }
      await ctx.sleep(POLL_INTERVAL_MS);
      res = await api.request<CreatedProject>("POST", "/projects", { body });
    }
    const project = res.data;
    if (!project?.id) throw new CliError("The API did not return a project id", { code: "BAD_RESPONSE" });
    if (res.status !== 201) {
      // 200 = an identical earlier request (possibly a concurrent one) created the project: the password
      // it set may not be ours.
      warn(
        ctx,
        json,
        "Warning: an identical earlier request created this project, so the password below may not be the\n" +
          `project's. Run \`relyt connection-string --project ${project.id} --yes\` to set a new password.`,
        { code: "PASSWORD_MAY_BE_STALE" },
      );
    }

    const compute = bool(values, "wait")
      ? await waitForCompute(ctx, api, project.id, { timeoutMs: Math.max(0, deadline - ctx.now()), quiet: json })
      : ((await primaryCompute(api, project.id)) ?? null);
    const url = compute?.host
      ? connectionString({ role: DEFAULT_ROLE, password, host: compute.host, database: DEFAULT_DATABASE })
      : null;

    if (json) {
      printJson(ctx, { project, compute, connectionString: url });
      return;
    }
    println(ctx, `Created project ${project.name ?? name} (${project.id}) in ${project.region ?? region}.`);
    if (compute) println(ctx, `Compute ${compute.id}: ${compute.status ?? "unknown"}`);
    if (url) {
      println(ctx, "");
      println(ctx, "Connection string (the password is shown only once; store it securely):");
      println(ctx, url);
      if (compute?.status !== "READY") {
        println(ctx, "");
        println(ctx, `The compute is still starting; check with \`relyt projects list\` or rerun with --wait.`);
      }
    } else {
      println(ctx, "");
      println(ctx, "The compute has no host yet, so no connection string can be shown.");
      println(ctx, `When it is ready, run \`relyt connection-string --project ${enc(project.id)} --yes\` (sets a new password).`);
    }
  },
};
