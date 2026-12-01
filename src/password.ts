import { randomBytes } from "node:crypto";

export const DEFAULT_ROLE = "relytdb_owner";
export const DEFAULT_DATABASE = "relytdb";

/** 32 URL-safe characters (192 bits of entropy). */
export function generatePassword(): string {
  return randomBytes(24).toString("base64url");
}

export function connectionString(opts: { role: string; password: string; host: string; database: string }): string {
  const e = encodeURIComponent;
  return `postgresql://${e(opts.role)}:${e(opts.password)}@${opts.host}/${e(opts.database)}?sslmode=require`;
}
