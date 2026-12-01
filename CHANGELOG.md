# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the package uses
[Semantic Versioning](https://semver.org/).

## [0.1.0] - Unreleased

Initial release.

### Added

- `relyt login` / `relyt logout`: validate an API key and store it in the config directory (mode 0600);
  `RELYT_API_KEY` takes precedence.
- `relyt projects list` and `relyt projects create` (local password generation, `--wait` until the
  compute is READY, connection string printed once).
- `relyt connection-string` and `relyt env pull`: rotate a role password (requires `--yes`) and print a
  connection string or write `DATABASE_URL` / `DATABASE_URL_DIRECT` to `.env`.
- `relyt init`: configure the remote Relyt MCP server for Claude Code, Cursor and Codex (OAuth by
  default, `--api-key-header` to use `RELYT_API_KEY`).
- `relyt new`: create a temporary database without an account (proof of work, agent identity stored
  outside `.env`) and write its connection strings and claim link to `.env`.
- `relyt claim`: claim a database created with `relyt new` into an organization through the browser.
- `relyt env pull` uses the agent identity for unclaimed databases (no API key, no rotation).
- `--json` output for every command, `--api-url` / `RELYT_API_URL`, exit codes 1 (API error) and
  2 (usage error).

[0.1.0]: https://github.com/relytcloud/relyt-cli/releases/tag/v0.1.0
