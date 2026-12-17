# Specs

OpenAPI descriptions used by Facet's tests and demos. Each entry records where it came from.

| File | What | Source |
|---|---|---|
| `halvard.json` | Halvard Security API (fictional vendor), OpenAPI 3.1, 12 operations | Generated from `apps/demo-vendor-api/src/{schemas,routes}.ts` by `pnpm --filter @facet-app/demo-vendor-api spec:generate`. A test fails if this file drifts from the code; the running mock serves the same document at `GET /openapi.json`. |

Planned: a large real public OpenAPI description (M2), DefectDojo's schema and a Wazuh description (M1b).

## Things in `halvard.json` the spec parser (M2) must handle
- `$ref` to `#/components/schemas`, `#/components/responses`.
- `allOf` composition (`HostDetail` = `Host` + agent fields).
- Nullable fields written the 3.1 way: `type: ["string", "null"]` (`fix_version`, `resolved_at`).
- Enums (`severity`, `status`), formats (`date-time`, `date`, `email`, `ipv4`), a 0-100 integer score (`risk_score`).
- List envelopes with a nested `data` array and cursor pagination.
- Actions as `POST /{collection}/{id}/{verb}`, with business context (side effects, reversibility) in `description`.
