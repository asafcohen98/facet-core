# @facet/contracts

Extracts each component's **contract** from its TypeScript source: props with types, required flags,
enums, defaults and descriptions, array item shapes, and callback props as events. The mapper reads
contracts, never component source.

```bash
pnpm contracts:extract apps/demo-vendor-ui config/components/halvard/contracts.json [--argtypes argtypes.json]
```

- **react-docgen-typescript** finds the exported components and reads their docs, defaults and required
  flags. The **TypeScript checker** (same program) resolves each prop's full shape, which react-docgen
  reports only as a type name (`HostRow[]`). Helpers and type-only exports are skipped.
- **Storybook argTypes** are an optional second source (`--argtypes`, a JSON object
  `{ Component: { prop: { description?, options? } } }`): they can fill a missing description and narrow
  a free `string`/`number` to its allowed options. They never override a type TypeScript pins down and
  never add props.
- Types Facet cannot bind data to (React nodes, class instances, mixed unions) are `{ kind: 'unknown' }`.

CI regenerates `config/components/halvard/contracts.json` and fails if it changed.
