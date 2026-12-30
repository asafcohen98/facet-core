# Cordon design system

One component library, shadcn/ui (Tailwind v4 + Radix), with the Cordon brand as tokens. The console,
the MCP app and the SDK's React components all draw from `@facet/ui`. Nothing else renders UI.

The brand: dark by default (charcoal and ivory), flat surfaces, 1px hairlines, crisp radii, Geist and
Geist Mono, gate states as 11px uppercase mono pills. No glows, gradients or heavy shadows.

## Layers

| Layer | Where | What goes there |
| --- | --- | --- |
| Tokens | `packages/ui/src/styles.css` | Every colour, the radius, the fonts. The only file with a colour value. |
| Primitives | `packages/ui/src/components/ui/*.tsx` | shadcn/ui components, one per file, each part marked with `data-slot`. |
| Brand and renderer | `packages/ui/src/Brand.tsx`, `WidgetView.tsx` | The Cordon mark, and the renderer of the UI contract. |
| Compositions | `apps/console/src/components/*.tsx` | The console's own patterns, built only from primitives. |
| Screens | `apps/console/src/*.tsx` | Pages, built from compositions and primitives. |

## Tokens

Use them through Tailwind: `bg-card`, `text-muted-foreground`, `border-allow/40`. Never write a colour.

| Token | Use |
| --- | --- |
| `background`, `foreground` | The page and its text. |
| `card`, `popover` (+ `-foreground`) | Raised surfaces: cards, dialogs, menus. |
| `muted`, `muted-foreground` | Quiet surfaces (code, tracks) and secondary text. |
| `primary`, `secondary`, `accent` (+ `-foreground`) | Buttons and hover or selected states. |
| `border`, `input`, `ring` | Hairlines, field borders, focus rings. |
| `destructive` | Destructive buttons and field errors (same value as `deny`). |
| `allow`, `approval`, `deny`, `redacted` (+ `-bg`) | Gate states: what Cordon decided. Text, borders, tints, badges. |
| `sidebar`, `sidebar-foreground`, `sidebar-accent`, `sidebar-border`, `sidebar-ring` | The console's sidebar. |
| `--radius` | 6px. `rounded-md` for controls and cards, `rounded-sm` for badges. |
| `font-sans`, `font-mono` | Geist for text, Geist Mono for policies, hashes, ids and latency. |

Gate state words and colours stay together: `allow` for what runs or is shown, `approval` for what waits
or needs a look, `deny` for what is stopped, hidden or broken, `redacted` for masked values, `mono` for
neutral facts. Integration health reads `answering` (allow), `needs attention` (approval) and
`not answering` (deny), from `apps/console/src/components/status.tsx`.

Type scale: page title `text-2xl font-semibold tracking-tight`; section title `text-xl font-semibold`;
card title from `CardTitle`; body `text-sm`; captions and dense lists `text-xs`; numbers `tabular-nums`.

## Primitives (`@facet/ui`)

| Need | Use |
| --- | --- |
| A button or a clickable row | `Button` (`default`, `outline`, `secondary`, `ghost`, `link`, `destructive`; sizes `sm`, `default`, `lg`, `icon`) |
| A state or a count | `Badge` (`allow`, `approval`, `deny`, `redacted`, `mono`, plus shadcn's `default`, `secondary`, `outline`) |
| A surface with a title | `Card`, `CardHeader`, `CardTitle`, `CardDescription`, `CardAction`, `CardContent`, `CardFooter` |
| A row in a list (a request, a step, a version) | `Item` (`outline`; sizes `default`, `sm`, `xs`), `ItemContent`, `ItemTitle`, `ItemDescription`, `ItemActions`, `ItemMedia`, `ItemGroup` |
| A table of records | `Table`, `TableHeader`, `TableBody`, `TableRow`, `TableHead`, `TableCell` |
| A labelled control | `Field` (`vertical` or `horizontal`), `FieldLabel`, `FieldDescription`, `FieldError` |
| Text input | `Input`, `Textarea` |
| A choice from a list | `NativeSelect` (`size="sm"`, `width="fit"` in tables and toolbars). The native picker works in agent frames, on phones and in tests. |
| On or off | `Switch` |
| A failure or a warning that stays on screen | `Alert` (`destructive`, `warning`, `success`) |
| Progress through steps | `Progress` (colour the bar with `[&>[data-slot=progress-indicator]]:bg-allow`) |
| Waiting | `Spinner` |
| A modal | `Dialog` and its parts |
| Switching views in place | `Tabs` |
| A hint on hover | `Tooltip` |
| The app frame | `SidebarProvider`, `Sidebar`, `SidebarHeader`, `SidebarContent`, `SidebarMenu`, `SidebarMenuItem`, `SidebarMenuButton`, `SidebarMenuBadge`, `SidebarFooter`, `SidebarInset` |

The Sidebar is shadcn's, trimmed: the same parts, names, slots and tokens, without collapse-to-icons, the
cookie or the mobile sheet. From `md` up it is a fixed column; below, it sits on top and scrolls sideways.

## Console compositions (`apps/console/src/components`)

| Composition | Use |
| --- | --- |
| `PageHeader` | The top of every page: title, one line on what it is for, page-wide actions. |
| `SectionHeader` | A heading inside a page, with an optional badge. |
| `StatGrid`, `StatCard` | Two to four headline numbers. |
| `EmptyState` | A list or card with nothing in it yet, in one muted line. |
| `ErrorAlert` | A read or a step that failed, at the top of what it affects. |
| `ResultMessage` | The result of a step just taken, under the control that took it. |
| `CodeBlock` | Code, YAML or a payload to read or copy. |
| `HealthBadge`, `HEALTH` | An integration's health in the same words and colours everywhere. |

## Rules

1. Build screens from `@facet/ui` and the compositions. No raw `<button>`, `<input>`, `<select>`,
   `<textarea>` or `<table>` in the console, and no second component library.
2. Never write a colour outside `styles.css`: no hex, `rgb()`, Tailwind palette colours (`text-red-500`,
   `bg-white`) or arbitrary colours (`bg-[#111]`). Add a token if one is missing.
3. No inline `style` in the console. Primitives may use it for a computed value (the progress bar).
4. A pattern used on two screens becomes a composition; a composition that another app needs moves to
   `@facet/ui`.
5. Change a primitive's look in its file (shadcn's way: the code is ours), not with overrides on every use.
6. Keep `data-testid`s when changing markup: the Playwright tests read them.

`apps/console/src/design-system.test.ts` checks rules 1 to 3 and that each primitive carries its
`data-slot`, in `pnpm test`.

## Adding a shadcn component

From `packages/ui`: `pnpm dlx shadcn@latest add <name>` (the CLI reads `components.json`), then change its
`@/lib/utils` and `@/components/ui/...` imports to relative paths, since packages export TS source and
consumers do not resolve `@/`. Export it from `src/index.ts`. Add its dependencies with `pnpm add`.
