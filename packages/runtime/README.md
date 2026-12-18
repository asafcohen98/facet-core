# @facet/runtime

Element core. Today: the **element manifest**, the single source of truth that the gateway, the elements, Studio and
the MCP server read, and **binding** records to component props with an approved `mapping.json` (M4).
Fetching through the gateway and wrappers arrive in M5.

## Binding (`src/bind.ts`)

`parseMapping(json)` validates mapping.json with a strict zod schema. `bindList(records, mapping)` returns
`{ [dataProp]: items }` for list components; `bindRecord(record, mapping)` returns props for one record.
Deterministic only: the runtime depends on the mapping's schema, not on `@facet/mapper`, so no model code
can reach an element bundle. Paths read own properties only; only scalars reach props; an enum value the
mapping does not know, or a date that does not parse, becomes empty rather than guessed.

## The manifest (`src/manifest.ts`)

A zod schema (`parseManifest(json, source)`) for one element:

- purpose, when to use it, business context;
- each action's purpose, preconditions, side effects, reversibility (with the undo action) and blast radius;
- field classification (`public`, `internal`, `pii`, `secret`, `security-sensitive`);
- render policy (audience, surfaces, residency, time windows, masks, row scopes, volume, export, copy);
- action policy (decision, requesters, approvers, plan audience, time window);
- lifecycle (version, owner, approver, changelog, deprecation date).

The schema refuses:
- unknown keys and duplicate rule ids;
- undo actions that do not exist;
- invalid time zones;
- field paths that could reach an object prototype;
- an `approved` manifest that still has "needs review" items, unknown reversibility, or no approver.

`ruleRef(manifest, id)` gives the rule id written to the audit log: `manifest:<element>@<version>#<rule>`.

## Drafts from the spec (`src/draft.ts`)

`draftManifest(resource, …)` builds a draft from the parsed spec:
- purpose and side effects come from the operation descriptions;
- reversibility comes from known verb pairs (isolate ↔ release) and the descriptions;
- field classification is inferred from names, formats and descriptions.

Every inferred item is marked `needs-review`. No model runs: the drafts are deterministic.

```
pnpm manifests:draft halvard specs/halvard.json   # writes config/manifests/halvard/drafts/*.json
```

A PM reviews a draft and approves it into `config/manifests/<upstream>/<resource>.json` (by hand until M7b).

`checkManifest(manifest, resource)` reports drift against the current spec. It lists:
- fields not classified yet;
- fields that disappeared;
- actions the manifest does not list;
- actions that disappeared or were relabelled.

`explain(manifest)` is the business context shown in every element's Explain panel and, in M6, in MCP descriptions.
It contains no policy internals.
