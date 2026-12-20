# Studio mock-ups (M7a)

Clickable mock-ups of Facet Studio, built with **shadcn/ui** components (Radix + Tailwind CSS 4) and an aqua
primary colour, on Asaf's direction (Dec 20, 2026). Design notes: [`docs/studio-ux.md`](../../../docs/studio-ux.md).

Not part of the pnpm workspace: it has its own `package.json` with exact versions.

```bash
cd apps/studio/mock
npm install
npm run dev      # http://localhost:5173
npm run build    # dist/ opens from any folder (relative paths); no network at runtime
```

The flow is the product's: **Connect → Generate → Control → Embed** (Overview, Sources, Elements, Needs review,
Access, Embed and preview, Activity).

Data:
- `src/real.json`: **real** responses from DefectDojo 3.6.100 (33 findings) and Wazuh 5.0.0 (22 agents), copied
  from `specs/recordings/`.
- `src/seed.json`: Halvard (fictional demo vendor) hosts, alerts and users, from `apps/demo-vendor-api/src/seed.ts`.
- `src/data.ts`: elements, bindings with confidence, access rules and the activity log, following
  `config/manifests/halvard/` and `config/mappings/halvard/mapping.json`. Usage counts are sample numbers.

Navigation uses the URL hash (`#overview`, `#elements`, `#el-findings`, `#access`, `#embed`, ...). `⌘K` or `/`
opens the command palette; `g` then a letter jumps to a page.
