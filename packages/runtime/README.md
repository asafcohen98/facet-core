# @facet/runtime

Element core. Today: the **element manifest**, the single source of truth that the gateway, the elements, Studio and
the MCP server read, and **binding** records to component props with an approved `mapping.json` (M4).
Since M5 also the **element core** (`@facet/runtime/element`), which every wrapper calls.

## The element core (`src/element/`, M5)

`mount(host, { element, session, bundle?, neutral?, component?, pin?, onEvent? })` attaches a shadow root to
`host` and renders one element there:

1. **Session.** `session: { url, body }` is POSTed to the customer's own backend, which returns a short-lived
   element session (`{ token, expiresAt, gateway }`). It is cached and renewed a minute before expiry. A
   function can be passed instead (the iframe asks its parent).
2. **Render decision.** `GET /v1/elements/:element`. On deny the element shows "not available" and makes no
   data request. On allow it receives the field treatments, the Explain content and the resource schema,
   filtered to what this viewer may see.
3. **Mapping.** `GET /v1/elements/:element/mapping` for the pinned version (`facet-element-version`). The
   mapping names the component library release it was made for, and the bundle supplies that release's
   components and CSS. If no vendor component is mapped, the neutral kit renders instead.
4. **Data.** One list read through the gateway proxy, bound with `bindList` / `bindRecord`.
5. **Actions.** A component event (e.g. `onContain(id)`) is matched to the mapped action. The element shows
   one confirmation in the spec's words: the label plus the record's name, and the manifest's purpose, side
   effects and blast radius. It then sends `POST /v1/actions`; the outcome is allowed, sent for approval or
   not allowed.

The host page hears only outcomes: `ready`, `not-available`, `action` (operation and outcome) and `error`.
It never hears data. All API text renders as text. `scopeCss` rewrites a library's `:root`, `html` and
`body` rules to `:host`, so vendor CSS stays inside the element. The entry point turns on zod's jitless mode
because the elements origin forbids `eval`.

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
