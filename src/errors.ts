/** Error shown to the user. `exitCode` is 1 for API and runtime errors, 2 for usage errors. */
export class CliError extends Error {
  readonly code: string;
  readonly status: number | undefined;
  readonly exitCode: number;
  readonly hint: string | undefined;
  readonly retryAfter: number | undefined;

  constructor(
    message: string,
    opts: { code?: string; status?: number; exitCode?: number; hint?: string; retryAfter?: number } = {},
  ) {
    super(message);
    this.name = "CliError";
    this.code = opts.code ?? "ERROR";
    this.status = opts.status;
    this.exitCode = opts.exitCode ?? 1;
    this.hint = opts.hint;
    this.retryAfter = opts.retryAfter;
  }
}

/** Wrong flags, missing arguments or a choice the user has to make: exit code 2. */
export class UsageError extends CliError {
  constructor(message: string, opts: { code?: string; hint?: string } = {}) {
    super(message, { code: opts.code ?? "USAGE", exitCode: 2, hint: opts.hint });
    this.name = "UsageError";
  }
}
