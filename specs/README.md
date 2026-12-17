# Specs

OpenAPI descriptions used by Facet's tests and demos. Each entry records where it came from.

| File | What | Source |
|---|---|---|
| `halvard.json` | Halvard Security API (fictional vendor), OpenAPI 3.1, 12 operations | Generated from `apps/demo-vendor-api/src/{schemas,routes}.ts` by `pnpm --filter @facet-app/demo-vendor-api spec:generate`. A test fails if this file drifts from the code; the running mock serves the same document at `GET /openapi.json`. |
| `wazuh-5.0.0.yaml` | Wazuh server API 5.0.0, OpenAPI 3.0.0, 76 paths, 100 operations, verbatim | `https://github.com/wazuh/wazuh/blob/v5.0.0/api/api/spec/spec.yaml`, tag `v5.0.0`, commit `d474bba8f861e9f290fb032625ef4ad96898525a`, SHA-256 `a19bc45a33843c409d597e11f3ae8ed3900f659ae6c8821fb8032a87b78fe83c`. GPL-2.0, like Wazuh. |
| `wazuh-5.0.0.json` | The same spec as JSON. **What Facet reads.** | Derived from the YAML with PyYAML by `python3 -I apps/real-targets/scripts/wazuh-spec-to-json.py`, because the YAML is not valid YAML 1.2 (see `docs/upstreams.md`). `info.x-facet-derived-from` names the YAML's SHA-256; a test checks it. |
| `defectdojo-3.6.100.json` | DefectDojo API v2, OpenAPI 3.0.3, 190 paths, 371 operations, as served | `GET /api/v2/oa3/schema/?format=json` from the local `defectdojo/defectdojo-django:3.6.100` (2026-12-17). BSD-3-Clause, like DefectDojo. |
| `recordings/{wazuh,defectdojo}/` | Read responses from the seeded local tools (fictional Acme Bank data) | `pnpm --filter @facet-app/real-targets record`. Used by tests so CI never needs the real tools. A test checks every recorded path is in the stored spec and that no credential appears. |
| `keycloak-26.8.3.json` | Keycloak Admin REST API 26.8.3, OpenAPI 3.0.3, 274 paths, 415 operations, verbatim. **The large real public spec** the parser is tested against (M2). | `https://www.keycloak.org/docs-api/26.8.3/rest-api/openapi.json` (identical to `latest` on 2026-12-17), SHA-256 `64d48f2309475ddf5805406b43290dcd0f198a277f189395653a4825d21b1d42`. Apache-2.0, like Keycloak. Used only as parser input; Keycloak is not a demo upstream. |

## Things in `halvard.json` the spec parser (M2) must handle
- `$ref` to `#/components/schemas`, `#/components/responses`.
- `allOf` composition (`HostDetail` = `Host` + agent fields).
- Nullable fields written the 3.1 way: `type: ["string", "null"]` (`fix_version`, `resolved_at`).
- Enums (`severity`, `status`), formats (`date-time`, `date`, `email`, `ipv4`), a 0-100 integer score (`risk_score`).
- List envelopes with a nested `data` array and cursor pagination.
- Actions as `POST /{collection}/{id}/{verb}`, with business context (side effects, reversibility) in `description`.

## Things in the real specs the spec parser (M2) must handle
- Wazuh: OpenAPI 3.0 (`nullable`, not type arrays); list envelope `data.affected_items` with
  `total_affected_items` and `failed_items`; errors reported inside a `200` envelope; actions as
  `PUT /agents/{agent_id}/restart` and `DELETE /agents?agents_list=…` (bulk, query-addressed);
  `x-rbac-catalog` and per-operation `x-rbac-actions` (useful policy hints).
- DefectDojo: 371 operations, mostly CRUD; `{count, next, previous, results}` with `limit`/`offset`;
  multipart imports; unknown query parameters rejected.
