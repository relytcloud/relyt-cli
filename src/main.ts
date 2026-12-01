import { parseArgs, type ParseArgsConfig } from "node:util";
import { GLOBAL_OPTIONS, bool, type Command, type OptionDef } from "./command.js";
import { COMMANDS } from "./commands/index.js";
import type { Context } from "./context.js";
import { CliError, UsageError } from "./errors.js";
import { eprintln, println } from "./output.js";
import { version } from "./version.js";

function allOptions(): Record<string, OptionDef> {
  const all: Record<string, OptionDef> = { ...GLOBAL_OPTIONS };
  for (const cmd of COMMANDS) {
    for (const [name, def] of Object.entries(cmd.options)) {
      const prev = all[name];
      if (prev && prev.type !== def.type) throw new Error(`option --${name} has conflicting types`);
      all[name] = def;
    }
  }
  return all;
}

/** `--opt -` means "read from stdin"; parseArgs would reject the lone dash as an ambiguous value. */
function normalizeArgv(argv: string[], options: Record<string, OptionDef>): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    const name = a.startsWith("--") ? a.slice(2) : undefined;
    if (name && options[name]?.type === "string" && argv[i + 1] === "-") {
      out.push(`${a}=-`);
      i++;
    } else out.push(a);
  }
  return out;
}

function optionLines(options: Record<string, OptionDef>): string[] {
  const entries = Object.entries(options).map(([name, def]) => {
    const flag = `${def.short ? `-${def.short}, ` : "    "}--${name}${def.type === "string" ? ` <${def.value ?? "value"}>` : ""}`;
    return [flag, def.description] as const;
  });
  const width = Math.max(0, ...entries.map(([f]) => f.length));
  return entries.map(([f, d]) => `  ${f.padEnd(width)}  ${d}`);
}

export function rootHelp(): string {
  const width = Math.max(...COMMANDS.map((c) => c.name.length));
  return [
    `relyt ${version()} - command-line interface for Relyt One`,
    "",
    "Usage: relyt <command> [options]",
    "",
    "Commands:",
    ...COMMANDS.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`),
    "",
    "Global options:",
    ...optionLines(GLOBAL_OPTIONS),
    "",
    "Run `relyt <command> --help` for the options of a command.",
    "Docs: https://github.com/relytcloud/relyt-cli#readme",
  ].join("\n");
}

function commandHelp(cmd: Command): string {
  const lines = [`Usage: relyt ${cmd.name}${cmd.usage ? ` ${cmd.usage}` : " [options]"}`, "", cmd.summary];
  if (cmd.description) lines.push("", cmd.description);
  if (Object.keys(cmd.options).length) lines.push("", "Options:", ...optionLines(cmd.options));
  lines.push("", "Global options:", ...optionLines(GLOBAL_OPTIONS));
  return lines.join("\n");
}

function groupHelp(group: string): string | undefined {
  const cmds = COMMANDS.filter((c) => c.name.startsWith(`${group} `));
  if (!cmds.length) return undefined;
  const width = Math.max(...cmds.map((c) => c.name.length));
  return [
    `Usage: relyt ${group} <command> [options]`,
    "",
    "Commands:",
    ...cmds.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`),
  ].join("\n");
}

function findCommand(positionals: string[]): { cmd: Command; rest: string[] } | undefined {
  let best: { cmd: Command; rest: string[] } | undefined;
  for (const cmd of COMMANDS) {
    const words = cmd.name.split(" ");
    if (words.every((w, i) => positionals[i] === w) && (!best || words.length > best.cmd.name.split(" ").length)) {
      best = { cmd, rest: positionals.slice(words.length) };
    }
  }
  return best;
}

function reportError(ctx: Context, err: unknown, json: boolean): number {
  const e =
    err instanceof CliError
      ? err
      : new CliError(err instanceof Error ? err.message : String(err), { code: "INTERNAL_ERROR" });
  if (json) {
    const body: Record<string, unknown> = { code: e.code, message: e.message };
    if (e.status !== undefined) body.status = e.status;
    if (e.retryAfter !== undefined) body.retryAfter = e.retryAfter;
    if (e.hint) body.hint = e.hint;
    ctx.stderr(JSON.stringify({ error: body }) + "\n");
  } else {
    eprintln(ctx, `Error: ${e.message}`);
    if (e.hint) eprintln(ctx, e.hint);
  }
  return e.exitCode;
}

/** Run the CLI with the given arguments (without the node and script paths). Returns the exit code. */
export async function run(argv: string[], ctx: Context): Promise<number> {
  const json = argv.includes("--json");
  try {
    const options = allOptions();
    let parsed;
    try {
      parsed = parseArgs({
        args: normalizeArgv(argv, options),
        options: options as ParseArgsConfig["options"],
        allowPositionals: true,
        strict: true,
      });
    } catch (err) {
      throw new UsageError(err instanceof Error ? err.message : String(err));
    }
    const { values, positionals } = parsed as { values: Record<string, string | boolean | undefined>; positionals: string[] };

    if (positionals[0] === "help") {
      const target = positionals.slice(1);
      const found = target.length ? findCommand(target) : undefined;
      const text = found ? commandHelp(found.cmd) : target[0] ? groupHelp(target[0]) : undefined;
      println(ctx, text ?? rootHelp());
      return 0;
    }
    if (positionals.length === 0) {
      if (bool(values, "version")) {
        println(ctx, version());
        return 0;
      }
      println(ctx, rootHelp());
      return bool(values, "help") ? 0 : 2;
    }

    const found = findCommand(positionals);
    if (!found) {
      const group = groupHelp(positionals[0] as string);
      if (group && positionals.length === 1) {
        println(ctx, group);
        return bool(values, "help") ? 0 : 2;
      }
      throw new UsageError(`Unknown command: ${positionals.join(" ")}`, { hint: "Run `relyt --help` for the list of commands." });
    }
    const { cmd, rest } = found;
    if (bool(values, "help")) {
      println(ctx, commandHelp(cmd));
      return 0;
    }
    for (const name of Object.keys(values)) {
      if (values[name] !== undefined && !(name in GLOBAL_OPTIONS) && !(name in cmd.options)) {
        throw new UsageError(`Unknown option --${name} for \`relyt ${cmd.name}\``, {
          hint: `Run \`relyt ${cmd.name} --help\` for its options.`,
        });
      }
    }
    if (rest.length > (cmd.maxPositionals ?? 0)) {
      throw new UsageError(`Unexpected argument: ${rest.join(" ")}`, { hint: `Run \`relyt ${cmd.name} --help\`.` });
    }
    await cmd.run(ctx, { values, positionals: rest });
    return 0;
  } catch (err) {
    return reportError(ctx, err, json);
  }
}
