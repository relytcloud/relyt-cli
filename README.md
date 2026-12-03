# relytctl

Command-line interface for [Relyt One](https://relyt.one), the serverless Postgres platform.

```sh
npx relytctl --help
```

The npm package is `relytctl`; it installs the command `relyt` (and the alias `relytctl`), so after `npm install -g relytctl` you can run `relyt --help`.

Requires Node.js 20 or later. The CLI has no runtime dependencies.

## Quick start

```sh
# 1. Save an API key (create one in the Relyt console)
npx relytctl login --api-key "$RELYT_API_KEY"

# 2. Create a project and wait until it is ready; prints the connection string once
npx relytctl projects create --name my-app --wait

# 3. Write DATABASE_URL into ./.env (sets a new password for relytdb_owner)
npx relytctl env pull --yes

# 4. Let your AI coding tool use the Relyt MCP server
npx relytctl init
```

## Commands

Every command accepts `--help`, `--json` and `--api-url <url>`. `relyt --version` prints the version.

| Command | What it does |
| --- | --- |
| `relyt login [--api-key <key> \| --api-key -]` | Validates the key with `GET /organizations` and saves it |
| `relyt logout` | Deletes the saved key |
| `relyt projects list [--org <id>]` | Lists the projects of an organization |
| `relyt projects create --name <name> [--region <id>] [--org <id>] [--wait] [--timeout 10m]` | Creates a project and prints its connection string |
| `relyt connection-string [--project <id>] [--role <name>] [--database <name>] [--pooled] --yes` | Sets a new role password and prints a connection string |
| `relyt env pull [--project <id>] [--file .env] [--role <name>] [--database <name>] --yes` | Sets a new role password and writes `DATABASE_URL` / `DATABASE_URL_DIRECT` to `.env` |
| `relyt init [--client claude-code,cursor,codex] [--mcp-url <url>] [--api-key-header] [--force]` | Configures the Relyt MCP server for AI coding tools |
| `relyt new [--region <id>] [--file .env] [--source <name>] [--force]` | Creates a temporary database without an account (for AI agents) |
| `relyt claim [--project <id>] [--no-open] [--timeout <duration>]` | Claims a database made by `relyt new` into your organization |

### `login` / `logout`

```sh
relyt login --api-key rk_...          # key on the command line
relyt login --api-key - < key.txt     # key from stdin
pass show relyt | relyt login         # piped stdin is read automatically
relyt login                           # on a terminal: asks without echo
```

The key is never printed. `RELYT_API_KEY`, when set, takes precedence over the saved key, so CI jobs
do not need `login` at all.

### `projects list`

Lists the projects of your organization (newest first). If you belong to several organizations, pass
`--org <id>`. `--json` prints the `GET /projects` response array unchanged.

### `projects create`

```sh
relyt projects create --name my-app --region us-ca-01 --wait
```

Generates a strong random password for the `relytdb_owner` role on your machine, creates the project
and prints

```
postgresql://relytdb_owner:<password>@<host>/relytdb?sslmode=require
```

The password is shown only once; the API cannot read it back. The compute starts asynchronously: with
`--wait` the command polls every 3 seconds until it is `READY` (at most `--timeout`, default 10 minutes).
Without `--region`, the first region returned by `GET /regions` is used. `--json` prints
`{ "project": ..., "compute": ..., "connectionString": ... }`.

### `connection-string` and `env pull`

> **Warning:** both commands **set a new password** for the role (`relytdb_owner` by default) on the
> project's primary compute. Anything still using the previous password (deployed apps, other `.env`
> files, teammates) can no longer sign in. Passwords cannot be read back from the API, so this is the
> only way to produce a complete connection string. Both commands require `--yes`; on a terminal they
> ask instead.

```sh
DATABASE_URL="$(relyt connection-string --project obj-... --yes)"
relyt connection-string --pooled --yes        # through the connection pooler
relyt env pull --yes                          # writes ./.env
relyt env pull --file .env.local --yes
```

`env pull` sets `DATABASE_URL` (through the connection pooler when the compute has one, otherwise
direct) and `DATABASE_URL_DIRECT` (always direct). All other lines of the file are kept; existing
`DATABASE_URL` lines are rewritten in place. A new file is created readable only by you (mode 0600).
Values are written unquoted when they contain only URL-safe characters and in single quotes otherwise,
so nothing in them is expanded by dotenv loaders or shells.

Before the password is changed the CLI checks everything it can locally: that the `.env` file (or its
directory) is writable and not a symbolic link, and that the compute has a pooler host when you ask for
`--pooled`. If the file still cannot be written after the change, the new connection strings are
printed on stderr so the new password is not lost.

The project defaults to `RELYT_PROJECT_ID` in the `.env` file, else the only project of your
organization; otherwise pass `--project <id>`.

### `init`

Adds a remote MCP server named `relyt` to your AI coding tools:

| Client | File | Entry |
| --- | --- | --- |
| Claude Code | `./.mcp.json` | `{"mcpServers": {"relyt": {"type": "http", "url": "https://mcp.relyt.one/mcp"}}}` |
| Cursor | `./.cursor/mcp.json` | `{"mcpServers": {"relyt": {"url": "https://mcp.relyt.one/mcp"}}}` |
| Codex | `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`) | `[mcp_servers.relyt]` with `url = "https://mcp.relyt.one/mcp"` |

Without `--client`, Claude Code and Cursor are configured, and Codex too when its config directory
exists. By default the tool signs in with OAuth in the browser the first time it connects.

With `--api-key-header` the tool sends your API key from the `RELYT_API_KEY` environment variable
instead; the key itself is never written to these files:

- Claude Code: `"headers": {"Authorization": "Bearer ${RELYT_API_KEY}"}`
- Cursor: `"headers": {"Authorization": "Bearer ${env:RELYT_API_KEY}"}`
- Codex: `bearer_token_env_var = "RELYT_API_KEY"`

Other servers and settings in these files are kept. An existing `relyt` entry is left alone (and
reported) unless you pass `--force`. Running `init` twice changes nothing. The MCP URL is derived from
the API URL (`https://relyt.one/api/v1` uses `https://mcp.relyt.one/mcp`); for any other API URL pass
`--mcp-url`.

### `new` (no account needed)

```sh
npx relytctl new            # writes ./.env
npx relytctl new --json     # also prints the connection strings
```

Creates an anonymous Postgres database, meant for AI agents and quick experiments: no sign-up and no
API key. The command solves the small proof-of-work challenge the API asks for, waits until the
database is ready and writes these variables to the `.env` file (other lines are kept):

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Connection string through the pooler (direct when there is no pooler) |
| `DATABASE_URL_DIRECT` | Direct connection string |
| `RELYT_PROJECT_ID` | The project id (`obj-...`) |
| `RELYT_CLAIM_URL` | Link to claim the database; valid for about 15 minutes |
| `RELYT_EXPIRES_AT` | When the database is deleted unless it is claimed |

An existing `DATABASE_URL` in the file is only replaced with `--force`. The identity that owns the
database is stored in `agent.json` in the config directory (mode 0600), never in `.env`. Creation is
rate-limited per network; when the API answers 429 or 503 the CLI tells you how long to wait.

### `claim`

```sh
relyt claim
```

Makes a new claim link, opens it in your browser (`--no-open` to skip) and waits until you have
signed in and confirmed the claim in the Relyt console. The database then belongs to the organization
you chose and no longer expires, and the local agent identity is removed. Claiming rotates the owner
password, so afterwards run:

```sh
relyt login
relyt env pull --yes
```

With `--json`, the claim link is printed on stderr as a JSON line
`{"event": "claim_link", "claimUrl": ..., "userCode": ..., "expiresIn": ...}` and the final result on
stdout.

### `env pull` for an unclaimed database

In a directory created by `relyt new`, `env pull` refreshes `DATABASE_URL` and `DATABASE_URL_DIRECT`
with the database's agent identity: no API key, no password rotation and no `--yes` needed. Once the
database has been claimed, `env pull` switches to the API-key flow described above (and asks you to
`relyt login` if there is no key).

## Machine-readable output

With `--json`, each command prints one JSON document on stdout. Everything on stderr is JSON lines:
notices (`{"warning": {"code": ..., "message": ...}}`), events such as `claim_link`, and on failure the
error as the last line:

```json
{ "error": { "code": "NOT_LOGGED_IN", "message": "Not logged in", "status": 401 } }
```

(`status` only for HTTP errors, plus `hint` / `retryAfter` when known). Exit codes: `0` success, `1` API
or runtime error, `2` usage error (unknown option, missing argument, a choice to make such as `--org`,
or a missing `--yes`).

## Configuration

| Setting | Default | Override |
| --- | --- | --- |
| API base URL | `https://relyt.one/api/v1` | `--api-url`, `RELYT_API_URL`, or the URL used at `login` (https only; plain http is accepted for `localhost` / `127.0.0.1`) |
| Request timeout | 60 seconds | `RELYT_HTTP_TIMEOUT` (seconds) |
| API key | saved by `login` | `RELYT_API_KEY` (takes precedence) |
| Config directory | `$XDG_CONFIG_HOME/relyt` or `~/.config/relyt`; `%APPDATA%\relyt` on Windows | `RELYT_CONFIG_DIR` |

The API key is stored in `credentials.json` in the config directory, with mode 0600 in a 0700
directory. Requests send it in the `x-api-key` header. Identities of databases created with
`relyt new` are stored next to it in `agent.json` (mode 0600) until the database is claimed. The CLI
never writes through a symbolic link: if `.env`, `.mcp.json`, `.cursor/mcp.json`, the Codex
`config.toml` or a file in the config directory is a symlink, the command stops with an error.

## Development

```sh
pnpm install
pnpm run typecheck
pnpm test          # builds, then runs vitest; tests use a local fake API, no network
pnpm run scan      # public-repository hygiene scan
pnpm run gen:check # src/api/schema.d.ts matches openapi/relyt-v1.yaml
```

The API types in `src/api/schema.d.ts` are generated from the public Open API spec in
`openapi/relyt-v1.yaml` (also published at https://relyt.one/api-docs/openapi.yaml) with
`pnpm run gen`.

## License

[MIT](LICENSE)
