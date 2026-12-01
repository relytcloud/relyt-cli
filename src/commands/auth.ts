import { ApiClient, type Organization } from "../api/client.js";
import { str, type Command } from "../command.js";
import { credentialsPath, deleteCredentials, writeCredentials } from "../config.js";
import { CliError, UsageError } from "../errors.js";
import { printJson, println, warn } from "../output.js";
import { apiUrl, isJson } from "./common.js";

export const login: Command = {
  name: "login",
  summary: "Save an API key for later commands",
  usage: "[--api-key <key> | --api-key -]",
  description: [
    "Validates the key against the API and saves it, readable only by you, to the credentials file",
    "in your config directory. Without --api-key the key is read from stdin when it is piped, or",
    "asked for without echo on a terminal. Use `--api-key -` to read it from stdin explicitly.",
    "RELYT_API_KEY, when set, takes precedence over the saved key.",
  ].join("\n"),
  options: {
    "api-key": { type: "string", value: "key", description: "The API key, or - to read it from stdin" },
  },
  async run(ctx, { values }) {
    let key = str(values, "api-key");
    if (key === "-" || (key === undefined && !ctx.stdinIsTTY)) key = (await ctx.readStdin()).trim();
    else if (key === undefined) key = (await ctx.promptSecret("Relyt API key: ")).trim();
    if (!key) throw new UsageError("No API key given", { hint: "Pass --api-key <key>, or pipe the key on stdin." });
    if (/\s/.test(key)) throw new UsageError("The API key must not contain whitespace");

    const url = apiUrl(ctx, values);
    const api = new ApiClient(ctx, url, key);
    let orgs: Organization[];
    try {
      orgs = await api.get<Organization[]>("/organizations");
    } catch (err) {
      if (err instanceof CliError && err.status === 401) {
        throw new CliError("The API key was rejected", { code: "INVALID_API_KEY", status: 401 });
      }
      throw err;
    }
    const path = writeCredentials(ctx, { apiKey: key, apiUrl: url, savedAt: new Date(ctx.now()).toISOString() });
    if (ctx.env.RELYT_API_KEY && ctx.env.RELYT_API_KEY !== key) {
      warn(ctx, isJson(values), "Note: RELYT_API_KEY is set in your environment and takes precedence over the saved key.", {
        code: "ENV_KEY_PRECEDENCE",
      });
    }
    const organizations = orgs.map((o) => ({ id: o.id, name: o.name }));
    if (isJson(values)) {
      printJson(ctx, { loggedIn: true, apiUrl: url, credentialsPath: path, organizations });
      return;
    }
    println(ctx, `Logged in to ${url}.`);
    println(ctx, `Organizations: ${organizations.map((o) => `${o.name} (${o.id})`).join(", ") || "none"}`);
    println(ctx, `Credentials saved to ${path}`);
  },
};

export const logout: Command = {
  name: "logout",
  summary: "Delete the saved API key",
  options: {},
  async run(ctx, { values }) {
    const path = credentialsPath(ctx);
    const removed = deleteCredentials(ctx);
    if (isJson(values)) {
      printJson(ctx, { loggedOut: true, removed, credentialsPath: path });
      return;
    }
    println(ctx, removed ? `Removed ${path}` : "No saved API key.");
    if (ctx.env.RELYT_API_KEY) {
      warn(ctx, isJson(values), "Note: RELYT_API_KEY is still set in your environment.", { code: "ENV_KEY_SET" });
    }
  },
};
