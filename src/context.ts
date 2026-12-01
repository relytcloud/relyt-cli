import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

/** Everything a command touches outside its own code, so tests can run commands in-process. */
export interface Context {
  env: Record<string, string | undefined>;
  cwd: string;
  homedir: string;
  platform: NodeJS.Platform;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  /** Read all of stdin. */
  readStdin: () => Promise<string>;
  /** Ask a question on the terminal and return the answer line. */
  prompt: (question: string) => Promise<string>;
  /** Like prompt, without echoing what is typed. */
  promptSecret: (question: string) => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** Open a URL in the default browser. Failures are ignored. */
  openUrl: (url: string) => void;
  fetch: typeof fetch;
}

async function readAll(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return Buffer.concat(chunks).toString("utf8");
}

function promptLine(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function promptHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  process.stderr.write(question);
  return new Promise((resolve, reject) => {
    let value = "";
    const wasRaw = stdin.isRaw;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const done = (err?: Error) => {
      stdin.setRawMode(wasRaw);
      stdin.pause();
      stdin.removeListener("data", onData);
      process.stderr.write("\n");
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") return done();
        if (ch === "\u0003") return done(new Error("Cancelled"));
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

/** The command that opens an http(s) URL in the default browser, or undefined for any other URL. */
export function browserCommand(url: string, platform: NodeJS.Platform): [string, string[]] | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
  const href = parsed.href;
  if (platform === "darwin") return ["open", [href]];
  // rundll32 receives the URL as one argument; nothing re-parses it the way cmd /c start would.
  if (platform === "win32") return ["rundll32", ["url.dll,FileProtocolHandler", href]];
  return ["xdg-open", [href]];
}

function openInBrowser(url: string, platform: NodeJS.Platform): void {
  const command = browserCommand(url, platform);
  if (!command) return;
  try {
    const child = spawn(command[0], command[1], { stdio: "ignore", detached: true, shell: false });
    child.on("error", () => {});
    child.unref();
  } catch {
    // best effort
  }
}

export function processContext(): Context {
  return {
    env: process.env,
    cwd: process.cwd(),
    homedir: homedir(),
    platform: process.platform,
    stdout: (text) => void process.stdout.write(text),
    stderr: (text) => void process.stderr.write(text),
    stdinIsTTY: Boolean(process.stdin.isTTY),
    stdoutIsTTY: Boolean(process.stdout.isTTY),
    readStdin: readAll,
    prompt: promptLine,
    promptSecret: promptHidden,
    sleep: (ms) => delay(ms),
    now: () => Date.now(),
    openUrl: (url) => openInBrowser(url, process.platform),
    fetch: (input, init) => fetch(input, init),
  };
}
