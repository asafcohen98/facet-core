# @facet-app/studio

Vendor console.

Dev: http://127.0.0.1:5173

## Mapping preview (M4, M4b)
<http://127.0.0.1:5173/mapping> shows what the mapper proposed for Halvard (`config/mappings/halvard/mapping.json`):
each binding in business words with its conversion, confidence and a "Review" flag below 0.6, next to the
vendor's own Carbon components rendering live Halvard data read through the gateway (as Sam, SOC lead).
There is no Halvard-specific glue on the page. Carbon's CSS loads only on this route. Approving or changing
bindings is the Studio's job in M7.

Since M4b the page reads the published mapping from the gateway (`GET /v1/elements/:element/mapping`), the
synced spec, contracts and open sync review items from the vendor's config (`GET /api/studio/config` in the dev
vendor backend, `FACET_CONFIG_DIR`), and renders the component library release the mapping names. After a
contract sync it follows the new element version with no code change; `/mapping?pin=1.0.0` shows what an embed
pinned to 1.0.0 receives. Review items ("Contract changes waiting for you") are shown in business words.

## Element gallery
`pnpm db:up && pnpm dev`, then open <http://127.0.0.1:5173/gallery>. Every element on the page is generated from
`specs/halvard.json`. Switch the look with `?tokens=facet` or `?tokens=halvard` (or the switch on the page); no
component code changes.

From M3 the page is a real element session. Everything it shows and does goes through the Facet gateway:
- `vendor-backend.ts` stands in for the vendor's own server. `POST /api/facet-session {"as": …}` exchanges the demo
  vendor key (`FACET_VENDOR_KEY`, kept in the Vite process) for a 10-minute element session for that persona's
  organisation. The browser only ever holds that session token.
- "Signed in as" switches persona, or use `?as=`:
  - `analyst`: Ana, analyst at Acme Bank (Enterprise).
  - `soc-lead`: Sam, SOC lead at Acme Bank.
  - `partner`: Max, MSSP partner working Acme Bank's incidents.
  - `standard-lead`: Bea, SOC lead at Borealis Credit Union (Standard plan).
- From M3b each element first asks the gateway for its render decision (`GET /v1/elements/…`):
  - a denied element shows "not available" with the manifest's reason and reads nothing;
  - masked fields arrive already masked;
  - "Explain" opens the approved business context;
  - "Export CSV" downloads through the gateway when the viewer's audience may export.
- Reads use `GET /v1/upstreams/halvard/…`; buttons show the gateway's decision from `GET /v1/actions`; clicks send
  `POST /v1/actions`. Isolating a host as Ana creates an approval request; Sam approves it in the approvals panel,
  and only then does the gateway call Halvard.
- The audit panel shows the tenant's hash-chained log and its verdict (SOC lead only; analysts see "not available").
  Filter it to action decisions (default), render decisions, or everything including reads.
