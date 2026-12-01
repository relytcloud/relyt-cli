import { rmSync } from "node:fs";
import { join } from "node:path";
import type { Context } from "./context.js";
import { readJsonFile, writeSecretFile } from "./fsutil.js";

export const DEFAULT_API_URL = "https://relyt.one/api/v1";

export interface Credentials {
  apiKey: string;
  apiUrl?: string;
  savedAt?: string;
}

export interface AgentIdentity {
  assertion: string;
  apiUrl: string;
  createdAt: string;
  expiresAt?: string;
}

export interface AgentStore {
  projects: Record<string, AgentIdentity>;
}

/** $RELYT_CONFIG_DIR, else %APPDATA%\relyt on Windows, else $XDG_CONFIG_HOME/relyt or ~/.config/relyt. */
export function configDir(ctx: Context): string {
  if (ctx.env.RELYT_CONFIG_DIR) return ctx.env.RELYT_CONFIG_DIR;
  if (ctx.platform === "win32") return join(ctx.env.APPDATA ?? join(ctx.homedir, "AppData", "Roaming"), "relyt");
  return join(ctx.env.XDG_CONFIG_HOME || join(ctx.homedir, ".config"), "relyt");
}

export const credentialsPath = (ctx: Context) => join(configDir(ctx), "credentials.json");
export const agentStorePath = (ctx: Context) => join(configDir(ctx), "agent.json");

export function readCredentials(ctx: Context): Credentials | undefined {
  const c = readJsonFile<Credentials>(credentialsPath(ctx));
  return c && typeof c.apiKey === "string" && c.apiKey ? c : undefined;
}

export function writeCredentials(ctx: Context, creds: Credentials): string {
  const path = credentialsPath(ctx);
  writeSecretFile(path, JSON.stringify(creds, null, 2) + "\n");
  return path;
}

/** Returns true when a credentials file was removed. */
export function deleteCredentials(ctx: Context): boolean {
  const path = credentialsPath(ctx);
  const existed = readJsonFile<unknown>(path) !== undefined;
  rmSync(path, { force: true });
  return existed;
}

function normalizeUrl(url: string): string {
  return url.replace(/\/+$/, "");
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Whether an API URL is acceptable: https, or http on the loopback interface only. */
export function isAllowedApiUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || (u.protocol === "http:" && LOOPBACK.has(u.hostname));
  } catch {
    return false;
  }
}

/** --api-url, else $RELYT_API_URL, else the URL saved by `relyt login`, else the default. */
export function resolveApiUrl(ctx: Context, flag: string | undefined): string {
  const url = flag || ctx.env.RELYT_API_URL || readCredentials(ctx)?.apiUrl || DEFAULT_API_URL;
  return normalizeUrl(url);
}

/** $RELYT_API_KEY takes precedence over the saved credentials. */
export function resolveApiKey(ctx: Context): { key: string; source: "env" | "file" } | undefined {
  if (ctx.env.RELYT_API_KEY) return { key: ctx.env.RELYT_API_KEY, source: "env" };
  const creds = readCredentials(ctx);
  return creds ? { key: creds.apiKey, source: "file" } : undefined;
}

export function readAgentStore(ctx: Context): AgentStore {
  const store = readJsonFile<AgentStore>(agentStorePath(ctx));
  return store && typeof store.projects === "object" && store.projects ? store : { projects: {} };
}

export function writeAgentStore(ctx: Context, store: AgentStore): void {
  writeSecretFile(agentStorePath(ctx), JSON.stringify(store, null, 2) + "\n");
}
