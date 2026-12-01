# relyt

Command-line interface for [Relyt One](https://relyt.one), the serverless Postgres platform.

```sh
npx relyt --help
```

Requires Node.js 20 or later. Commands are being added; see the [changelog](CHANGELOG.md).

## Development

```sh
pnpm install
pnpm run typecheck
pnpm test          # builds, then runs vitest
pnpm run scan      # public-repository hygiene scan
pnpm run gen:check # src/api/schema.d.ts matches openapi/relyt-v1.yaml
```

The API types in `src/api/schema.d.ts` are generated from the public Open API spec in
`openapi/relyt-v1.yaml` (also published at https://relyt.one/api-docs/openapi.yaml) with
`pnpm run gen`.

## License

[MIT](LICENSE)
