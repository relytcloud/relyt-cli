import type { Context } from "./context.js";

export function printJson(ctx: Context, value: unknown): void {
  ctx.stdout(JSON.stringify(value, null, 2) + "\n");
}

export function println(ctx: Context, text = ""): void {
  ctx.stdout(text + "\n");
}

export function eprintln(ctx: Context, text = ""): void {
  ctx.stderr(text + "\n");
}

/** Render rows as a left-aligned text table with a header. */
export function table(headers: string[], rows: string[][]): string {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));
  const fmt = (cells: string[]) =>
    cells
      .map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i] ?? 0)))
      .join("  ")
      .trimEnd();
  return [fmt(headers), ...rows.map(fmt)].join("\n");
}

/** A non-fatal notice on stderr: prose, or one JSON line `{"warning": {...}}` with --json. */
export function warn(ctx: Context, json: boolean, message: string, extra: Record<string, unknown> = {}): void {
  if (json) ctx.stderr(JSON.stringify({ warning: { message, ...extra } }) + "\n");
  else eprintln(ctx, message);
}
