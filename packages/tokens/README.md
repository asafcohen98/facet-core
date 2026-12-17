# @facet/tokens

The only customisation surface for Facet's elements. Token files are W3C Design Tokens (DTCG) JSON;
this package turns them into a Mantine theme, an ECharts theme and plain CSS variables, so changing
tokens restyles every element and nobody forks components.

```ts
import { resolveTokens, toMantineTheme, toMantineCssVariablesResolver, toEChartsTheme, toCssText } from '@facet/tokens';
const tokens = resolveTokens(json);           // validates, resolves {aliases}
<MantineProvider theme={toMantineTheme(tokens)} cssVariablesResolver={toMantineCssVariablesResolver(tokens)} forceColorScheme={tokens.colorScheme}>
echarts.registerTheme('facet', toEChartsTheme(tokens));
style.textContent = toCssText(tokens);        // :root, :host { --facet-… }
```

| Token | Meaning |
|---|---|
| `color.accent`, `color.on-accent` | Brand accent and text on it |
| `color.neutral`, `color.background`, `color.surface`, `color.border` | Greys and surfaces |
| `color.text`, `color.text-muted` | Text |
| `color.status.{danger,warning,success,info}` | Status colours |
| `color.chart.1…n` (≥ 3) | Chart series |
| `radius.base` | Corner radius (0–32 px) |
| `font.family.{body,heading,mono}`, `font.size.base` | Type (11–20 px) |
| `density.scale` | Spacing multiplier (0.6–1.6) |
| `mode.color-scheme` | `light` or `dark` |

Accepted value forms: hex strings or 2025.10 colour objects (`hex` is read); `"6px"`, `"0.5rem"` or
`{ "value": 6, "unit": "px" }`. Every shipped set is tested for WCAG contrast (text 4.5:1, status
colours 3:1). Font names are checked so a token cannot inject CSS.

Shipped sets: `tokens/facet.tokens.json` (Facet's neutral default) and `tokens/halvard.tokens.json`
(the fictional vendor's brand: dark, ember accent, square corners, compact).
