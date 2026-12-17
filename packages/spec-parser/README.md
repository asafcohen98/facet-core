# @facet/spec-parser

OpenAPI 3.0 / 3.1 → Facet's resource model. Pure, deterministic, no network.

```ts
import { parseSpec } from '@facet/spec-parser';
const model = parseSpec(JSON.parse(text)); // { resources, warnings, stats }
```

- **Schemas:** local `$ref`s (cycle-safe, JSON pointer escapes, 3.1 sibling overrides), `allOf` merge,
  `oneOf`/`anyOf` folded into optional fields, nullable in both dialects (`nullable: true`,
  `type: [x, "null"]`, `anyOf: [..., {type: null}]`, `enum: [..., null]`). External refs produce a
  warning, not a crash. Swagger 2.0 is rejected with a clear error.
- **Resources:** grouped by path. `GET /hosts` (an array, or an envelope like `data`, `results`,
  `data.affected_items`) is a list; `GET /hosts/{id}` the detail; non-list reads are singletons.
  Path params before the collection (`/admin/realms/{realm}/users`) are scope params.
- **Pagination:** cursor, offset (`offset`, `first`, `skip`) or page, with the limit param.
- **Field kinds:** enum → badge, date-time → time, date → date, 0–100 number → meter, ip (format or
  name) → ip, email, url, boolean, number, id, list, object, else text. Nested objects become dot
  paths (`os.name`). Secret-looking fields are flagged `sensitive`.
- **Actions:** every write attaches to the nearest collection (`POST /hosts/{id}/isolate` → hosts,
  item scope). Label = the operation's summary (first sentence, ≤ 48 chars), else derived from the
  path verb, so a button's text and its call come from the same operation (principle 4).
- **Inferred policy (deny by default):** `DELETE` and destructive verbs (isolate, delete, disable,
  revoke, wipe, quarantine, plus synonyms such as remove, purge, logout) → `approval`; every other
  write → `block` until a person allows it. Each action carries the reason.

Tested on Halvard (fictional), Wazuh 5.0.0, DefectDojo 3.6.100 and Keycloak 26.8.3 (415 operations),
each in well under a second.
