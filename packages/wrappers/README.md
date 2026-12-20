# @facet/wrappers

Thin framework wrappers over the element core (`@facet/runtime/element`), and a generator that builds
one per element for a vendor. M5.

| Delivery | Use | How |
|---|---|---|
| React | `<HostsTable sessionUrl="/acme/facet-session" />` | `defineReactElement` → a host `<div>`; the element renders in its shadow root |
| Vue | `<HostsTable session-url="..." @event="..." />` | `defineVueElement` |
| Angular | `<halvard-hosts-table [sessionUrl]="..." (event)="...">` | `defineAngularElement` (standalone component; decorators applied as functions) |
| Plain HTML | `<script type="module" src="https://elements…/mount.js">` then `FacetHalvard.mount(el, 'HostsTable', { sessionUrl })` | `defineGlobal` |
| Sandboxed iframe | `FacetHalvard.frame(el, 'HostsTable', { sessionUrl })` | `embedFrame` (page) + `startFrame` (`frame.html` on the elements origin) |

Every wrapper takes:
- `sessionUrl`: the customer backend's endpoint that mints a Facet element session.
- `sessionBody` (optional): sent in the session request.
- `version` (optional): defaults to the version the wrapper was generated for; `'current'` follows the latest.
- `onEvent` (optional): receives outcomes only, never data.
- `refreshKey` (optional): changing it refetches the element.

## Generated wrappers

`pnpm wrappers:generate` writes `generated/<upstream>/` from `config/manifests/` and `config/mappings/`:
- one wrapper per vendor component the mapping uses;
- one neutral wrapper for each element without one;
- built-ins, such as `Approvals`.

It also writes `kits.ts` (the vendor library releases with their CSS, plus Facet's neutral kit),
`mount.ts` (served as `/mount.js`) and `frame.html`.

Nothing from the spec is baked in: labels, fields and props come from the gateway at run time. A contract
sync therefore needs no regeneration; only a new element does. CI runs `pnpm wrappers:generate --check`.

## Elements origin (`pnpm dev` → http://127.0.0.1:5176)

A separate origin serving `/mount.js` and `/frame.html` with:

```
default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' <gateways>;
frame-ancestors <customer origins>; base-uri 'none'; form-action 'none';
require-trusted-types-for 'script'; trusted-types 'none'
```

- `FACET_EMBED_ORIGINS` sets the customer origins allowed to frame elements and load `mount.js`.
- `FACET_GATEWAYS` sets the gateways a session may name.
- `FACET_ELEMENTS_PORT` sets the port.

**Iframe protocol** (`src/frame/protocol.ts`). The frame asks its parent for a session; the parent fetches
one from its own backend and replies. Each side accepts a message only if:
- its `origin` is the expected one, and
- its `source` is the expected window (`iframe.contentWindow` or `window.parent`).

The frame also refuses:
- parents that are not on its allowlist;
- sessions that name an unknown gateway.

The frame reports only events and its height.

In the POC this is a Vite dev server (no HMR). A built bundle with the same headers comes with M8.
