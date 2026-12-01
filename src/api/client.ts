import type { Context } from "../context.js";
import { CliError } from "../errors.js";
import { version } from "../version.js";
import type { components } from "./schema.js";

export type Organization = components["schemas"]["Organization"];
export type Project = components["schemas"]["Project"];
export type CreatedProject = components["schemas"]["CreatedProject"];
export type Compute = components["schemas"]["Compute"];
export interface Region {
  id?: string;
  desc?: string;
}

export interface ApiResponse<T> {
  status: number;
  data: T;
  headers: Headers;
}

export interface RequestOptions {
  query?: Record<string, string | undefined>;
  /** JSON body. */
  body?: unknown;
  headers?: Record<string, string>;
  /** Send `Authorization: Bearer <token>` instead of the API key. */
  bearer?: string;
  /** Non-2xx statuses returned to the caller instead of thrown. */
  accept?: number[];
}

/** Seconds from a Retry-After header (delta-seconds or HTTP date). */
export function retryAfterSeconds(headers: Headers, now = Date.now()): number | undefined {
  const v = headers.get("retry-after");
  if (!v) return undefined;
  if (/^\d+$/.test(v.trim())) return Number(v.trim());
  const t = Date.parse(v);
  return Number.isNaN(t) ? undefined : Math.max(0, Math.ceil((t - now) / 1000));
}

/** Turn an error response into a CliError. Handles `{error, code}` and `{error: {code, message}}`. */
export function apiError(status: number, body: unknown, headers: Headers): CliError {
  let message = `Request failed with HTTP ${status}`;
  let code = `HTTP_${status}`;
  if (body && typeof body === "object" && "error" in body) {
    const b = body as { error: unknown; code?: unknown };
    const e = b.error;
    if (typeof e === "string") {
      message = e;
      if (typeof b.code === "string") code = b.code;
    } else if (e && typeof e === "object") {
      const o = e as { code?: unknown; message?: unknown };
      if (typeof o.message === "string") message = o.message;
      if (typeof o.code === "string") code = o.code;
    }
  } else if (typeof body === "string" && body.trim() && body.length < 300) {
    message = `${message}: ${body.trim()}`;
  }
  let hint: string | undefined;
  if (status === 401 && !code.startsWith("invalid_")) {
    hint = "Check your API key: run `relyt login --api-key <key>` or set RELYT_API_KEY.";
  } else if (code === "API_KEY_READ_ONLY") {
    hint = "This needs a read-write API key.";
  }
  return new CliError(message, { status, code, hint, retryAfter: retryAfterSeconds(headers) });
}

export const DEFAULT_HTTP_TIMEOUT_S = 60;

/** Per-request timeout: $RELYT_HTTP_TIMEOUT seconds, default 60. */
export function httpTimeoutMs(env: Record<string, string | undefined>): number {
  const n = Number(env.RELYT_HTTP_TIMEOUT);
  return (Number.isFinite(n) && n > 0 ? n : DEFAULT_HTTP_TIMEOUT_S) * 1000;
}

export class ApiClient {
  constructor(
    private readonly ctx: Context,
    readonly baseUrl: string,
    private readonly apiKey?: string,
  ) {}

  async request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<ApiResponse<T>> {
    const url = new URL(this.baseUrl + path);
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, v);
    const headers: Record<string, string> = {
      accept: "application/json",
      "user-agent": `relyt-cli/${version()} node/${process.versions.node}`,
      ...opts.headers,
    };
    if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
    else if (this.apiKey) headers["x-api-key"] = this.apiKey;
    let body: string | undefined;
    if (opts.body !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(opts.body);
    }
    let res: Response;
    let text: string;
    const timeoutMs = httpTimeoutMs(this.ctx.env);
    try {
      res = await this.ctx.fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) });
      text = await res.text();
    } catch (err) {
      const name = (err as { name?: string }).name;
      if (name === "TimeoutError" || name === "AbortError") {
        throw new CliError(`Request to ${url.origin} timed out after ${timeoutMs / 1000}s`, {
          code: "TIMEOUT",
          hint: "Retry, or raise RELYT_HTTP_TIMEOUT (seconds).",
        });
      }
      const cause = (err as { cause?: { code?: string; message?: string } }).cause;
      const detail = cause?.code ?? cause?.message ?? (err instanceof Error ? err.message : String(err));
      throw new CliError(`Could not reach ${url.origin}: ${detail}`, {
        code: "NETWORK_ERROR",
        hint: "Check your network connection and --api-url / RELYT_API_URL.",
      });
    }
    let data: unknown = text;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        // keep the raw text
      }
    } else data = undefined;
    if (!res.ok && !opts.accept?.includes(res.status)) throw apiError(res.status, data, res.headers);
    return { status: res.status, data: data as T, headers: res.headers };
  }

  async get<T>(path: string, opts?: RequestOptions): Promise<T> {
    return (await this.request<T>("GET", path, opts)).data;
  }
}

export const enc = encodeURIComponent;
