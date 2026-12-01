import type { Context } from "./context.js";

export interface OptionDef {
  type: "string" | "boolean";
  short?: string;
  /** Placeholder shown in help, for string options. */
  value?: string;
  description: string;
}

export type OptionValues = Record<string, string | boolean | undefined>;

export interface CommandArgs {
  /** Option values, global options included. */
  values: OptionValues;
  /** Positionals after the command words. */
  positionals: string[];
}

export interface Command {
  /** Command words, for example "projects list". */
  name: string;
  summary: string;
  /** Extra help text shown below the usage line. */
  description?: string;
  /** Usage line after "relyt <name>". */
  usage?: string;
  options: Record<string, OptionDef>;
  /** Number of positionals accepted (default 0). */
  maxPositionals?: number;
  run: (ctx: Context, args: CommandArgs) => Promise<void>;
}

export const GLOBAL_OPTIONS: Record<string, OptionDef> = {
  json: { type: "boolean", description: "Print machine-readable JSON on stdout" },
  "api-url": {
    type: "string",
    value: "url",
    description: "API base URL (default: $RELYT_API_URL or https://relyt.one/api/v1)",
  },
  help: { type: "boolean", short: "h", description: "Show help" },
  version: { type: "boolean", short: "v", description: "Show the version" },
};

export function str(values: OptionValues, name: string): string | undefined {
  const v = values[name];
  return typeof v === "string" ? v : undefined;
}

export function bool(values: OptionValues, name: string): boolean {
  return values[name] === true;
}
