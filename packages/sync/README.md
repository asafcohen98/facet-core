# @facet/sync

Contract sync (M4b): when the vendor's API or component library changes, re-sync the bindings with no
internal maintenance (principle 7).

```
pnpm sync halvard --spec <new-spec.json> --contracts <new-contracts.json> [--config <dir>] [--spec-root <dir>]
```

1. **Diff** the last synced contracts (`specs/<upstream>.json`, `config/components/<upstream>/contracts.json`)
   against the new ones: added, removed or renamed fields; type changes; enum values added or removed;
   actions added or removed; component props renamed or removed; events. A rename needs the same type and
   format and a similarity ≥ 0.6 on description, enum values and name; below that it is a removal plus an
   addition.
2. **Re-map affected bindings only.** Bindings no change touches are kept byte for byte. Renames are
   carried over (type re-checked). Anything else that touches a bound field opens a review item, with the
   mapper's fresh suggestion as the proposal.
3. **Publish or hold, per element.** If something goes live (a published pair, a rename or a new hidden
   field), the element's manifest gets a new minor version, a changelog entry and its renames; the previous
   version's mappings are archived. A pair with a review item keeps serving its previous mapping (renames
   applied). A new field is never bound or classified: it stays hidden until a person classifies it.

Files written: `config/manifests/<upstream>/*.json`, `config/mappings/<upstream>/mapping.json`,
`config/mappings/<upstream>/archive/<element>@<version>.json`, `config/sync/<upstream>/reviews.json`,
and the new snapshots. Everything is validated first; on any error nothing is written.

The gateway serves pinned versions from these files (`facet-element-version` header, see
`packages/gateway`). The scheduler, webhooks and fetching by URL / git ref / npm version come with M7.

Pure functions: `diffSpecs`, `diffContracts`, `syncPair`, `syncUpstream`. Tests: `src/sync.test.ts`
(the four scripted changes and the breaking cases).
