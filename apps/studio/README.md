# @facet-app/studio

Vendor console.

Dev: http://127.0.0.1:5173

## Element gallery (M2)
`pnpm dev`, then open <http://127.0.0.1:5173/gallery>. Every element on the page is generated from
`specs/halvard.json` and shows live data from the Halvard demo API. Switch the look with
`?tokens=facet` or `?tokens=halvard` (or the switch on the page); no component code changes.
The page reads Halvard through a read-only dev proxy that adds the demo API key on the server
(`HALVARD_API_KEY`, `HALVARD_API_URL`); the gateway replaces it in M3. Actions are not sent in M2.
