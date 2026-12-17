# @facet/ui

Facet's neutral element kit, for vendors with no design system of their own: Mantine + TanStack Table
(+ Virtual) + Apache ECharts. Themed only by tokens (`@facet/tokens`).

| Export | What it is |
| --- | --- |
| `FacetThemeProvider` | Turns a token set into the Mantine theme, CSS variables and ECharts theme |
| `ResourceElement` | Spec resource + response body → table and detail, or a single card |
| `DataTable` | Sortable, virtualised table; columns picked from the spec's fields |
| `DetailCard` | One record, every field labelled from the spec, with its actions |
| `ActionButton` | An action in its policy state: `allow`, `approval`, `block`, `running`, `requested` |
| `FieldValue` | One value rendered by field kind (badge, meter, time, ip, list…) |
| `KpiStat`, `NotAvailable` | KPI tile; the "not available" state a denied element shows |
| `EChart` + `timelineOption`, `heatmapOption`, `graphOption` | Alert timelines, MITRE heatmap, attack and asset graphs |

## Rules the kit enforces
- **API data is data.** Every value is a React text node. There are no HTML sinks; ESLint bans them.
  Chart tooltips use ECharts `renderMode: 'richText'`, so labels never go through HTML. Tests render the
  seeded hostile alert (`<img onerror>` and `<script>`) and check that no element or handler appears.
- **Labels come from the spec.** A button's text is the action's `label` from the parsed operation, and its
  `data-operation` is that same operation.
- **Deny by default.** A blocked action is a disabled button with the reason. An `approval` action opens a
  request and never runs. Destructive actions confirm before they run, even when they are allowed.
- **Sensitive fields are masked** (`••••••`). Classification-based masking from policy arrives in M3b.
- **Tokens are the only customisation.** Components take no colour, font or radius props.

## Tests
`pnpm vitest run --project ui` runs in happy-dom against the real `specs/halvard.json`.
