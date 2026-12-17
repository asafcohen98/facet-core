# @facet-app/studio

Vendor console.

Dev: http://127.0.0.1:5173

## Element gallery
`pnpm db:up && pnpm dev`, then open <http://127.0.0.1:5173/gallery>. Every element on the page is generated from
`specs/halvard.json`. Switch the look with `?tokens=facet` or `?tokens=halvard` (or the switch on the page); no
component code changes.

From M3 the page is a real element session. Everything it shows and does goes through the Facet gateway:
- `vendor-backend.ts` stands in for the vendor's own server. `POST /api/facet-session {"as": "analyst" | "soc-lead"}`
  exchanges the demo vendor key (`FACET_VENDOR_KEY`, kept in the Vite process) for a 10-minute element session for
  Acme Bank. The browser only ever holds that session token.
- "Signed in as" switches between Ana (analyst) and Sam (SOC lead), or use `?as=`.
- Reads use `GET /v1/upstreams/halvard/…`; buttons show the gateway's decision from `GET /v1/actions`; clicks send
  `POST /v1/actions`. Isolating a host as Ana creates an approval request; Sam approves it in the approvals panel,
  and only then does the gateway call Halvard.
- The audit panel shows the tenant's hash-chained log and its verdict (SOC lead only; analysts see "not available").
