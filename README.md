# Facet

Spec + components in, governed embeddable elements out. See [CLAUDE.md](CLAUDE.md) for the product and
principles, and [PLAN.md](PLAN.md) for milestones and status.

## Quick start

Requires Node 22+, pnpm 10 (`corepack enable`), Docker.

```sh
pnpm install
pnpm db:up        # Postgres + Redis on 127.0.0.1
pnpm dev          # every service and front end
pnpm test         # unit tests (Vitest), including the tenant-escape suite
pnpm e2e          # Playwright end-to-end; boots `pnpm dev` itself
```

| Service | URL |
|---|---|
| Gateway | http://127.0.0.1:4000/healthz |
| MCP server (MCP endpoint `POST /mcp`, see `docs/mcp.md`) | http://127.0.0.1:4100/healthz |
| Demo vendor API (Halvard) | http://127.0.0.1:4200/openapi.json (key: `Bearer hv_demo_acme_bank_local_only`) |
| Studio | http://127.0.0.1:5173 |
| Demo vendor UI (Storybook) | http://127.0.0.1:5174 |
| Demo customer (Acme Bank): React app, plain HTML page | http://127.0.0.1:5175, http://127.0.0.1:5175/plain.html (`?as=soc-lead` for Sam) |
| Elements origin (`mount.js`, iframe page) | http://127.0.0.1:5176/mount.js |
| Reference MCP Apps host (sandbox proxy on :5178) | http://127.0.0.1:5177 (`?as=soc-lead` for Sam) |

## Security checks (also run in CI on every push)

```sh
pnpm security:lockfile       # lockfile policy
pnpm security:audit          # dependency vulnerabilities (high+ fails)
pnpm security:semgrep        # SAST; needs semgrep installed
pnpm security:semgrep-test   # tests for Facet's own Semgrep rules
pnpm test:tenant-escape      # cross-tenant suite
pnpm start:servers & pnpm security:dast   # ZAP baseline; needs Docker
```

CI also runs gitleaks over full history, an OSV scan, a CycloneDX SBOM and dependency review on PRs.
See [docs/threat-model.md](docs/threat-model.md).

## Adding an HTTP route

Every route must be either listed in `tests/tenant-escape/src/services.ts` as public (with a reason)
or have a cross-tenant case in `tests/tenant-escape/src/registry.ts`. CI fails otherwise.
