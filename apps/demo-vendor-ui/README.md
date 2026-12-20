# @facet-app/demo-vendor-ui

**Halvard UI**: the fictional vendor's own React component library, built on IBM Carbon
(`@carbon/react`). Facet must render these components, unchanged, bound to the Halvard API.

Dev: Storybook at http://127.0.0.1:5174 (telemetry disabled). Build: `pnpm build` → `storybook-static/`.

## Components

| Component | Props (Halvard UI names) | Events |
|---|---|---|
| `HostsTable` | `rows[]: { id, name, platform, assignee, risk, address, state, lastCheckIn }`, `title`, `description`, `loading` | `onContain(id)`, `onRelease(id)` |
| `AlertFeed` | `items[]: { key, level, heading, mitreId, asset, raisedAt, summary, open }`, `title`, `maxItems` | `onAcknowledge(key)` |
| `RiskCard` | `name`, `score`, `caption`, `trend` | `onInvestigate()` |
| `ActionButton` | `label`, `tone`, `busy`, `disabled`, `disabledReason`, `confirmMessage` | `onTrigger()` |

## Deliberately different from the API

The UI team named things their own way, so binding them to the API is a real mapping problem (M4).
A test fails if the names converge.

| API field (Halvard API) | Component prop (Halvard UI) | Transform needed |
|---|---|---|
| `hostname` | `HostsTable.rows[].name`, `RiskCard.name`, `AlertFeed.items[].asset` | none |
| `os` | `rows[].platform`, `RiskCard.caption` | none |
| `owner` | `rows[].assignee` | none |
| `risk_score` | `rows[].risk`, `RiskCard.score` | none |
| `ip` | `rows[].address` | none |
| `status: online \| isolated` | `rows[].state: active \| contained` | enum map |
| `last_seen` | `rows[].lastCheckIn` | none |
| `severity: critical … informational` | `items[].level: sev1 … sev5` | enum map |
| `title` | `items[].heading` | none |
| `technique` | `items[].mitreId` | none |
| `created_at` | `items[].raisedAt` | none |
| `description` | `items[].summary` | none |
| `status: open \| resolved` | `items[].open: boolean` | enum → boolean |
| `id` | `items[].key` | none |
| `isolateHost` / `releaseHost` | `onContain` / `onRelease` | event → action |
| `resolveAlert` | `onAcknowledge` | event → action |

All text props render as React text children: no component uses raw HTML.

## Scripted next release (M4b)
`@facet-app/demo-vendor-ui/next` is Halvard UI 1.1.0: `HostsTable` rows take `label` instead of `name`;
everything else is 1.0.0. Its contracts: `pnpm contracts:extract apps/demo-vendor-ui
specs/releases/halvard-ui-next.contracts.json --entry src/next/index.ts --version 1.1.0`.
