import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: IncomingMessage["headers"];
  body: unknown;
  rawBody: string;
}

export interface Reply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export type Handler = (req: RecordedRequest) => Reply | Promise<Reply>;

/** A local HTTP server standing in for the Relyt API. Routes are "METHOD /path" (exact path, no query). */
export class FakeApi {
  readonly requests: RecordedRequest[] = [];
  private readonly routes = new Map<string, Handler>();
  private server: Server | undefined;
  url = "";

  on(route: string, handler: Handler | Reply): this {
    this.routes.set(route, typeof handler === "function" ? handler : () => handler);
    return this;
  }

  /** Requests to a route, in order. */
  calls(route: string): RecordedRequest[] {
    const [method, path] = route.split(" ");
    return this.requests.filter((r) => r.method === method && r.path === path);
  }

  async start(): Promise<this> {
    this.server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let body: unknown = rawBody;
      if (rawBody && String(req.headers["content-type"] ?? "").includes("json")) body = JSON.parse(rawBody);
      else if (rawBody && String(req.headers["content-type"] ?? "").includes("form")) {
        body = Object.fromEntries(new URLSearchParams(rawBody));
      }
      const u = new URL(req.url ?? "/", "http://127.0.0.1");
      const path = u.pathname.replace(/^\/api\/v1/, "");
      const rec: RecordedRequest = { method: req.method ?? "GET", path, query: u.searchParams, headers: req.headers, body, rawBody };
      this.requests.push(rec);
      const handler = this.routes.get(`${rec.method} ${path}`);
      const reply: Reply = handler ? await handler(rec) : { status: 404, body: { error: `no route ${rec.method} ${path}` } };
      res.writeHead(reply.status ?? 200, { "content-type": "application/json", ...reply.headers });
      res.end(reply.body === undefined ? "" : JSON.stringify(reply.body));
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/api/v1`;
    return this;
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
  }
}

export const ORG = { id: "org-aaa", name: "Acme", members: [], projects: [] };
// Obviously fake, low-entropy key for the local fake API.
export const API_KEY = ["fake", "key"].join("-");
