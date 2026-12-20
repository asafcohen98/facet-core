# @facet-app/demo-customer

Acme Bank's apps, embedding Halvard's elements (M5). Fictional company, demo data only.

| Page | URL | Delivery |
|---|---|---|
| React app | http://127.0.0.1:5175/ | generated React wrappers (`@facet/wrappers/generated/halvard/react`) |
| Plain HTML | http://127.0.0.1:5175/plain.html | `mount.js` from the elements origin, plus the same HostsTable in a sandboxed iframe |

Query parameters:
- `?as=analyst` (Ana, the default) or `?as=soc-lead` (Sam, who also sees the Approvals element).
- `?version=current` follows the latest element version; by default embeds use the version their wrapper
  was generated for.
- `?now=<epoch ms>` fixes relative times for screenshots.

`customer-backend.ts` stands in for Acme's server. It signs the user in through the dev switch and exchanges
the demo vendor key for a short-lived element session at `POST /acme/facet-session`. Only that session
reaches the browser. In production this hop runs Acme → Halvard → Facet.

`src/acme.css` styles generic selectors (`table`, `td`, `button`) on purpose, loudly: none of it reaches the
elements.

The demo moment is in `e2e/m5-customer.spec.ts`. Ana asks to contain a device in the React app; Sam approves
on the plain page; after a refresh both pages, and the iframe, show the device as contained.
