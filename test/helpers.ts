import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "../src/context.js";
import { run } from "../src/main.js";

export function tempDir(prefix = "relyt-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export interface TestContext extends Context {
  out: string[];
  err: string[];
  opened: string[];
  slept: number[];
  stdinText: string | undefined;
  answers: string[];
}

/** A Context with captured output, a fake clock and no real sleeping. */
export function makeCtx(overrides: Partial<TestContext> = {}): TestContext {
  const home = overrides.homedir ?? tempDir("relyt-home-");
  let clock = 1_700_000_000_000;
  const ctx: TestContext = {
    out: [],
    err: [],
    opened: [],
    slept: [],
    stdinText: undefined,
    answers: [],
    env: { RELYT_CONFIG_DIR: join(home, ".config", "relyt") },
    cwd: tempDir("relyt-cwd-"),
    homedir: home,
    platform: "linux",
    stdout: (t) => void ctx.out.push(t),
    stderr: (t) => void ctx.err.push(t),
    stdinIsTTY: false,
    stdoutIsTTY: false,
    readStdin: async () => ctx.stdinText ?? "",
    prompt: async () => ctx.answers.shift() ?? "",
    promptSecret: async () => ctx.answers.shift() ?? "",
    sleep: async (ms) => {
      ctx.slept.push(ms);
      clock += ms;
    },
    now: () => clock,
    openUrl: (url) => void ctx.opened.push(url),
    fetch: (input, init) => fetch(input, init),
    ...overrides,
  };
  return ctx;
}

export async function runCli(ctx: TestContext, ...argv: string[]) {
  ctx.out.length = 0;
  ctx.err.length = 0;
  const code = await run(argv, ctx);
  return { code, stdout: ctx.out.join(""), stderr: ctx.err.join("") };
}
