import { createHash, randomUUID } from "node:crypto";
import { ApiClient, enc } from "./api/client.js";
import { readAgentStore, writeAgentStore, type AgentIdentity } from "./config.js";
import type { Context } from "./context.js";
import { CliError } from "./errors.js";

export const JWT_BEARER_GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const MAX_POW_ATTEMPTS = 4;
/** Above this the work would take far too long on a laptop; treat it as a broken or hostile answer. */
export const MAX_POW_BITS = 32;

/** Number of leading zero bits of a byte string. */
export function leadingZeroBits(bytes: Uint8Array): number {
  let n = 0;
  for (const b of bytes) {
    if (b !== 0) return n + Math.clz32(b) - 24;
    n += 8;
  }
  return n;
}

/** Find s such that sha256(`${challenge}:${s}`) has at least `bits` leading zero bits. */
export function solvePow(challenge: string, bits: number): string {
  if (!Number.isInteger(bits) || bits < 0 || bits > MAX_POW_BITS) {
    throw new CliError(`Unsupported proof-of-work difficulty: ${bits}`, { code: "POW_UNSUPPORTED" });
  }
  for (let i = 0; ; i++) {
    const s = String(i);
    if (leadingZeroBits(createHash("sha256").update(`${challenge}:${s}`).digest()) >= bits) return s;
  }
}

interface AgentErrorBody {
  error?: { code?: string; message?: string };
  pow_challenge?: string;
  difficulty_bits?: number;
  project?: { id?: string };
}

export interface CreatedIdentity {
  identity_assertion: string;
  project: { id: string; branch_id?: string; expires_at?: string };
}

export interface AgentCredentials {
  database_url: string;
  database_url_pooled?: string | null;
  expires_at?: string;
}

export interface ClaimCode {
  verification_uri?: string;
  verification_uri_complete?: string;
  user_code: string;
  expires_in?: number;
  interval?: number;
}

/** Friendlier messages for the agent endpoints' error codes. */
export function explainAgentError(err: unknown, apiUrl: string): unknown {
  if (!(err instanceof CliError)) return err;
  const wait = err.retryAfter !== undefined ? ` Try again in ${err.retryAfter} seconds.` : " Try again later.";
  const make = (message: string, hint?: string) =>
    new CliError(message, { code: err.code, status: err.status, retryAfter: err.retryAfter, hint });
  switch (err.code) {
    case "rate_limited":
      return make(`Too many anonymous databases were created from your network today.${wait}`,
        "Or sign in and use `relyt login` + `relyt projects create`.");
    case "anonymous_disabled":
      return make(`Anonymous database creation is paused right now.${wait}`);
    case "not_enabled":
      return make(`Anonymous databases are not enabled on ${apiUrl}.`);
    case "upstream_failed":
      return make(`${err.message.replace(/\.$/, "")}.${wait}`);
    default:
      return err;
  }
}

/** POST /agent/identity, solving the proof-of-work challenge. */
export async function createIdentity(
  api: ApiClient,
  body: Record<string, unknown>,
  onSolving?: (bits: number) => void,
): Promise<CreatedIdentity> {
  const headers = { "idempotency-key": randomUUID() };
  const request: Record<string, unknown> = { ...body };
  for (let attempt = 0; attempt < MAX_POW_ATTEMPTS; attempt++) {
    const res = await api.request<CreatedIdentity & AgentErrorBody>("POST", "/agent/identity", {
      body: request,
      headers,
      accept: [400, 409],
    });
    if (res.status === 200 || res.status === 201) {
      if (!res.data?.identity_assertion || !res.data.project?.id) {
        throw new CliError("The API did not return an identity", { code: "BAD_RESPONSE" });
      }
      return res.data;
    }
    const code = res.data?.error?.code;
    if (res.status === 409) {
      throw new CliError(`This request already created project ${res.data?.project?.id ?? "(unknown)"}`, {
        code: code ?? "idempotent_replay",
        status: 409,
        hint: "Its identity was not saved; run `relyt new` again for a new database.",
      });
    }
    if (code === "pow_required" && res.data.pow_challenge && typeof res.data.difficulty_bits === "number") {
      onSolving?.(res.data.difficulty_bits);
      request.pow_challenge = res.data.pow_challenge;
      request.pow_solution = solvePow(res.data.pow_challenge, res.data.difficulty_bits);
      continue;
    }
    if (code === "pow_invalid") {
      delete request.pow_challenge;
      delete request.pow_solution;
      continue;
    }
    throw new CliError(res.data?.error?.message ?? "Bad request", { code: code ?? "HTTP_400", status: 400 });
  }
  throw new CliError("The proof-of-work challenge was not accepted", { code: "pow_invalid", status: 400 });
}

export async function exchangeToken(api: ApiClient, assertion: string): Promise<string> {
  const res = await api.request<{ access_token?: string }>("POST", "/agent/token", {
    body: { grant_type: JWT_BEARER_GRANT, assertion },
  });
  if (!res.data?.access_token) throw new CliError("The API did not return an access token", { code: "BAD_RESPONSE" });
  return res.data.access_token;
}

/** GET credentials, waiting while the database is provisioned (202 + retry_after). */
export async function fetchCredentials(
  ctx: Context,
  api: ApiClient,
  projectId: string,
  token: string,
  timeoutMs: number,
  onWait?: (seconds: number) => void,
): Promise<AgentCredentials> {
  const deadline = ctx.now() + timeoutMs;
  for (;;) {
    const res = await api.request<AgentCredentials & { retry_after?: number }>(
      "GET",
      `/agent/projects/${enc(projectId)}/credentials`,
      { bearer: token },
    );
    if (res.status === 200 && res.data?.database_url) return res.data;
    const seconds = Math.max(1, Number(res.data?.retry_after) || 3);
    if (ctx.now() + seconds * 1000 > deadline) {
      throw new CliError("Timed out waiting for the database to be ready", {
        code: "TIMEOUT",
        hint: "Run `relyt env pull` later to fetch the connection strings.",
      });
    }
    onWait?.(seconds);
    await ctx.sleep(seconds * 1000);
  }
}

export async function createClaim(api: ApiClient, projectId: string, token: string): Promise<ClaimCode> {
  const res = await api.request<ClaimCode>("POST", `/agent/projects/${enc(projectId)}/claim`, { bearer: token });
  if (!res.data?.user_code) throw new CliError("The API did not return a claim code", { code: "BAD_RESPONSE" });
  return res.data;
}

export function saveIdentity(ctx: Context, projectId: string, identity: AgentIdentity): void {
  const store = readAgentStore(ctx);
  store.projects[projectId] = identity;
  writeAgentStore(ctx, store);
}

export function removeIdentity(ctx: Context, projectId: string): void {
  const store = readAgentStore(ctx);
  if (!(projectId in store.projects)) return;
  delete store.projects[projectId];
  writeAgentStore(ctx, store);
}

const sameUrl = (a: string, b: string) => a.replace(/\/+$/, "") === b.replace(/\/+$/, "");

/**
 * Whether an error from POST /agent/token means the project is no longer the agent's, so the saved
 * identity can be forgotten. 409 always means claimed. 401 (unknown or revoked assertion) only counts when
 * the request went to the deployment the identity was created on; with another --api-url it says nothing.
 */
export function isClaimedError(err: unknown, effectiveApiUrl: string, savedApiUrl: string): boolean {
  if (!(err instanceof CliError)) return false;
  if (err.status === 409) return true;
  return err.status === 401 && sameUrl(effectiveApiUrl, savedApiUrl);
}

/** A 401 from another deployment than the identity's: explain instead of forgetting the identity. */
export function wrongDeploymentError(err: unknown, effectiveApiUrl: string, savedApiUrl: string): unknown {
  if (err instanceof CliError && err.status === 401 && !sameUrl(effectiveApiUrl, savedApiUrl)) {
    return new CliError(err.message, {
      code: err.code,
      status: 401,
      hint: `This database was created on ${savedApiUrl}; run the command without --api-url.`,
    });
  }
  return err;
}
