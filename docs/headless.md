# Keep your own components (headless)

Your app already has its components, such as an `AlertsTable` or an `InvoiceList`, in React, Vue, Angular
or anything else. You keep them. Cordon only changes where they get their data and where a click goes:

- **The rows** come from Cordon for the person signed in, already through the Render Gate. A field their
  role may not see is not in the data at all. A masked field arrives masked.
- **The buttons**: each row lists only the actions this person may take now. Show a button when its
  action is listed, hide it otherwise.
- **The click** goes through Cordon's Action Gate with `act(rowId, actionId, input)`, which checks
  everything again and returns `executed`, `pending_approval`, `blocked` or `failed`.

Each action lists its `inputs`: `number`, `string`, `choice` (one of `options`; show a picker) or
`boolean` (show a switch and send `true` or `false`). The Action Gate refuses any other value.

Your component holds no access rules. The rules live in the manifest, and the same manifest drives the
ready-made widgets and AI agents.

## The view

```ts
import { createCordonClient, createCordonView } from '@facet/embed';

const cordon = createCordonClient({ url: 'https://cordon.example.com', getToken: () => auth.accessToken() });
const alerts = createCordonView(cordon, 'alerts', { severity: 'critical' });

alerts.subscribe((state) => {
  // state.status: 'loading' | 'ready' | 'unavailable' | 'error'
  // ready: state.fields (key, label, masked, format), state.rows (id, values, actions)
});
await alerts.act(rowId, 'resolve', { note: 'False positive' });
```

`subscribe` follows the store contract (call now, then on every change, return an unsubscribe), so it
plugs into any framework. While someone is subscribed, the view follows role, policy and flag changes and
loads again by itself. Capability tokens never leave the view.

## React

```tsx
import { useCordonView } from '@facet/embed/react';

function AlertsTable() {
  const { state, act, has } = useCordonView(cordon, 'alerts', { severity: 'critical' });
  if (state.status !== 'ready') return <Spinner />;
  return state.rows.map((row) => (
    <AlertRow key={row.id} alert={row.values} showRawLog={has('raw_log')}>
      {row.actions.some((a) => a.id === 'resolve') && <button onClick={() => act(row.id, 'resolve')}>Resolve</button>}
    </AlertRow>
  ));
}
```

## Vue

```ts
import { useCordonView } from '@facet/embed/vue';

const { state, act } = useCordonView(cordon, 'alerts', { severity: 'critical' });
```

```vue
<tr v-for="row in state.status === 'ready' ? state.rows : []" :key="row.id">
  <td>{{ row.values.title }}</td>
  <td><button v-if="row.actions.some(a => a.id === 'resolve')" @click="act(row.id, 'resolve')">Resolve</button></td>
</tr>
```

## Angular

```ts
import { Injectable, signal } from '@angular/core';
import { createCordonView, type CordonViewState } from '@facet/embed';

@Injectable()
export class AlertsView {
  private view = createCordonView(cordon, 'alerts', { severity: 'critical' });
  readonly state = signal<CordonViewState>(this.view.get());
  private stop = this.view.subscribe((s) => this.state.set(s));
  act = this.view.act;
  ngOnDestroy() { this.stop(); }
}
```

## Svelte

A view is already a Svelte store: `{#if $alerts.status === 'ready'} … {/if}`.

## What to keep in mind

- Act on a row from the latest state. Each action can be used once; after an action the view loads again
  and the row comes back with fresh actions.
- An action that needs approval returns `pending_approval`. Show its `reason`, and put
  `<CordonApprovals>` where approvers work, or list `client.approvals()` in your own component.
- Acme Billing in this repo does exactly this: its invoice table is Acme's own
  (`apps/acme/src/portal/AcmeInvoices.tsx`), and its credits panel is Cordon's ready-made widget.

## Your component inside AI agents

The same component can show inside Claude or any other MCP host that supports MCP Apps. You build it once
more, as one self-contained HTML page, and connect it to Cordon through the host instead of over HTTP:

```tsx
import { App } from '@modelcontextprotocol/ext-apps';
import { createMcpAppClient } from '@facet/embed';
import { InvoicesTable } from './InvoicesTable'; // the component your own app already uses

const app = new App({ name: 'my-invoices', version: '1.0.0' }, {}, { autoResize: true });
const cordon = createMcpAppClient(app);
app.ontoolresult = (result) => cordon.receive(result.structuredContent);
createRoot(document.getElementById('root')!).render(<InvoicesTable client={cordon} />);
void app.connect();
```

Bundle it with its script and styles inline (Acme's build is `apps/acme/scripts/build-cordon-app.ts`), host
the file anywhere over https, and tell Cordon's MCP server which widget it replaces:

```
CORDON_WIDGET_APPS=invoices=https://app.example.com/cordon/invoices.html
```

What stays the same:

- The assistant still calls the widget tool, and still gets only the fields marked `toModel`.
- Your page gets the same redacted rows and buttons as on your own site, and every action goes through the
  Action Gate.
- The page has no network inside the host (its CSP allows none), so it can reach Cordon only through the
  host's bridge.
- If your page can't be fetched, people see Cordon's ready-made widget, or the last copy that loaded.

### Fit the frame

Inside an agent the component sits in a frame as wide as the chat column, narrower on a phone, in the
host's light or dark theme. `useCordonLayout(client)` tells it where it is (`surface`, `width`, `compact`,
`theme`, `touch`); in the company's own app it reports `surface: 'app'` and nothing changes:

```tsx
const { compact } = useCordonLayout(client);
const columns = compact ? COLUMNS.filter((c) => c.essential) : COLUMNS;
```

Acme's invoice table shows three columns in a narrow frame and all of them on its own site.

### Check that it fits

```
pnpm --filter @facet/mcp-apps fit-check path/to/page.html --payload sample-payload.json --out fit-report
```

It opens the page in a stand-in host at desktop width (light and dark) and phone width, with the host's
CSP, before and after pressing its first button. `fit-report/report.md` lists what would break it (the page
scrolling sideways, files loaded from the network, nothing shown) and what to improve (columns hidden
behind sideways scrolling, fixed-position dialogs the frame cuts off, small tap targets on a phone, a bright
panel in dark mode, a frame taller than hosts show), with a screenshot of every frame. It exits with 1 when
something would break, so it can run in the company's CI. The sample payload is any render of the widget,
such as one saved from a test.

## A widget that depends on the rest of your app (experimental)

A component from a real app rarely stands alone: it reads the router, a React Query client, a store,
a theme context. `pnpm widget:extract` lifts one such widget, from a React, Vue, Svelte or Angular app, into an agent
without changing its code.
It reads the file that mounts your app (`createRoot(...).render(...)`) and keeps its imports, its
start-up code and every provider. Only two things change:

- **The router.** `BrowserRouter` or `HashRouter` becomes a `MemoryRouter` that opens at the widget's
  page, and everything inside it becomes one route that shows the widget. A `RouterProvider` gets a
  memory router with the same route. Inside an agent's frame there is no page address to read.
- **The network.** Before any of your code runs, Cordon's layer takes over `fetch` and `XMLHttpRequest`
  (and so axios). A call to your API origin goes to Cordon through the agent's MCP bridge (`facet_http`),
  without your credentials. Any other destination (analytics, a third-party API, a websocket) is refused
  in the page, and the host's CSP refuses it again if something slips past.

```bash
pnpm widget:extract --app apps/watchpost --widget src/AlertsTable.tsx#AlertsTable \
  --route /teams/northwind/alerts --pattern /teams/:teamId/alerts \
  --api https://api.watchpost.example --out apps/watchpost/dist/cordon/alerts.html
```

It uses your app's own Vite config, and the result is one self-contained page, like any other company
page that Cordon serves (`CORDON_WIDGET_APPS`).

The page also takes from your `index.html` the inline scripts in its head (a config object your code
reads at start, such as `window.__APP_CONFIG__`, with your template plugin's values filled in) and the
elements in its body (the mount point and any portal targets). Inside the agent's sandboxed frame, where
the page has no origin of its own, `localStorage` and `sessionStorage` are kept in memory, and
`new URL(apiUrl, location.origin)` still reads a whole address.

### React Router 5

An app on React Router 5 often keeps its providers inside the router, and its own history in a module
(`createBrowserHistory()`, passed to `<Router history={history}>`, and used to navigate from code). So
its router and providers stay as they are, and two things change instead: `createBrowserHistory` and
`createHashHistory` make a memory history that opens at the widget's page, and the part of the root that
shows the app's pages (its `<Switch>`, or the end of the longest chain of providers, such as your
`<Routes />`) becomes a `<Route>` that renders the widget with its route props. A root that renders a
component declared in the same file (`<App />`) is read through to it. When the command can't tell
which element shows your pages, name it with `--outlet Routes`. Pages your root loads with
`lazy(() => import(...))` and no longer shows are left out of the build.

The Saleor dashboard (React Router 5, Apollo, its own `Router` wrapper, sign-in inside the router) lifts
this way: its warehouse section renders inside its own providers.

### An app that talks GraphQL

A GraphQL app sends its own queries, written for its own screens: fragments, aliases, `@include`, a
connection's `edges` and `pageInfo`. Give Cordon's MCP server your schema in `CORDON_BACKEND_OPENAPI`
(SDL, or the JSON an introspection query returns), and it reads each root field of each query:

- **A widget's list field** goes through the Render Gate and comes back in the shape the query asks:
  `edges { node }` or `nodes`, `pageInfo`, `totalCount`, `__typename` from the schema, and the record's own
  objects and lists (its address, its shipping zones) where the API keeps them. A field the gate withheld
  from this person, or one Cordon does not hold, is null. An object the schema says is always there comes
  back with its fields null, and a list as empty, so the app shows nothing there instead of failing.
- **A widget's record field** (`warehouse(id:)`) answers a record from this person's render of the widget.
- **An action's mutation** goes through the Action Gate with the capability minted for that record.
- **A context entry's field** (below) comes back with only the fields the entry lists.
- **Any other root field** is null, with an error that says Cordon does not answer it inside an agent.

### Background settings a page reads (`context`)

A real page reads more than its list. As it starts, Saleor's warehouse page asks for its shop's limits, a
shop setting and its channels, and it does not run without them. These are the organisation's own settings,
not customer records, so they need no widget. List them under `context` in the manifest:

```yaml
context:
  shop:
    label: Shop settings
    source: { op: shop }
    fields: [id, useLegacyShippingZoneStockAvailability, limits.currentUsage.channels, limits.allowedUsage.channels]
  channels:
    label: Channels
    source: { op: channels }
    fields: [id, name, warehouses.id]
    requires: { permission: "channels:read" }   # optional, like a widget's
    widgets: [warehouses]                         # optional: only these widgets' pages may read it
```

- **Only the listed fields pass.** Each is a dot path to a plain value (or a list of them), from each record,
  and through lists (`warehouses.id` is the id of each of a channel's warehouses). An object at a path passes
  nothing: list its own fields. Any other field the page asks for is null.
- **Cordon asks for no more.** A GraphQL backend is sent a query for just these fields; a REST response is cut
  to them before it leaves the proxy.
- **Every read is checked and logged.** The entry's `requires` is checked for the person, as for a widget,
  and each read goes into the audit log (`context:<name>`, who, from which widget's page, what was sent).
- **A read another widget maps** (the channels widget, say) is still answered as context from another
  widget's page, with only these fields.

With `shop` and `channels` listed, Saleor's warehouse page opens inside the agent with its real warehouses,
read through the gates.

### Let the page say what it reads (`manifest:suggest`)

You don't have to find these reads by hand. `widget:extract --check` keeps every call the page made, with its
body, in `calls.json` beside its report (on your machine only; the report Cordon's console gets has no bodies).
For a GraphQL app, `manifest:suggest` reads the queries in it. For a REST app, the check notes which fields
of each JSON answer the page actually read (through `fetch`, `XMLHttpRequest`, axios or Angular's
`HttpClient`), and keeps those too. Either way, it adds to your manifest what the page reads:

```bash
pnpm manifest:suggest openapi.yaml --manifest cordon/manifest.yaml --calls widget-report/calls.json --out suggested.yaml
```

The check needs no sample answers for this: a read with none, or one the manifest does not map yet, is
answered with made-up values in your API description's shape (its own example when it gives one), so the
page goes on and shows what it reads. The report still marks an unmapped call as failing, since Cordon will
refuse it until the manifest maps it.

- **A field of a widget's records** the page selects or reads becomes a field of that widget, with the generator's
  safe defaults: sensitive-looking ones hidden or masked for everyone but `admin`, none sent to the AI model.
- **Any other read** becomes a background read with only the fields the page selects or reads, for you to
  confirm it is your organisation's settings and not customer records. A REST read whose path names one
  record (`/owners/{id}/notes`) is listed instead: make it a widget's list or record if people should see it.
- **A write no action maps** is listed for you, never drafted: only you can say who may take it.
- Names that look private (`privateMetadata`) are left out and listed.

A page that fails on a read Cordon did not answer stops before it sends the next one, so check the page
with the suggested manifest and suggest again until nothing is added. Saleor's warehouse page took two
rounds: the first added the shop settings, the channels and a field; the second, the channels' warehouses.
PetClinic's Angular owner list took one: its pets' names, which the generated manifest had withheld.

### A page too large for one file

Cordon serves company pages of up to 2 MiB, and a whole admin dashboard is far more: the Saleor dashboard's
warehouse section is 19.8 MB as one file (4.4 MB of code it runs at start, 10 MB it loads only when asked,
5 MB of fonts). When the one-file page is over the limit, the command makes it in parts instead:

- **The page** keeps the app's styles and a small loader (689 KiB for Saleor).
- **The parts**, written beside the page as `<name>.parts.json`: the app's code as chunks, a chunk over
  1 MB in pieces, and each font. Put the file next to the page you list in `CORDON_WIDGET_APPS`; Cordon
  reads it from there.
- **Inside the agent** the loader asks Cordon for the parts the app needs at start, through the host's
  bridge (`facet_part`, with the open view's key, like the app's API calls), and runs them as inline
  scripts, which the host's CSP allows while it refuses every fetch. The app's own lazy imports load their
  parts when the app asks for them, and a font loads the first time the page draws text in it.

The page and its parts hold the app's code and fonts only, never anyone's data, and Cordon hands a page's
parts only to that widget's open view.

### Vue

A Vue app works the same way. The command finds the file that mounts it (`createApp(App)...mount(...)`)
and keeps its plugins (Pinia, Vue Query, i18n, your own `app.use(...)`) and start-up code. Your `App.vue`
gives way to the widget. Your router keeps its options and guards, but `createRouter` gets a memory
history that opens at the widget's page and one route, the widget, so `app.use(router)` and
`router.isReady()` work unchanged. A single-file component is named without `#Export` (its default
export):

```bash
pnpm widget:extract --app apps/watchpost-vue --widget src/AlertsTable.vue \
  --route /teams/northwind/alerts --pattern /teams/:teamId/alerts \
  --api https://api.watchpost.example --out apps/watchpost-vue/dist/cordon/alerts.html
```

### Svelte

A Svelte app usually keeps its providers (Svelte Query's `QueryClientProvider`, contexts set with
`setContext`) in its `App.svelte`, around the router, so the command mounts your app as it is
(`mount(App, ...)`, with its props and start-up code). What changes is the router: every import of
`svelte-spa-router` gets a stand-in `Router` that shows only the widget, with the params its page would
have (`params.teamId`), and hides the layout around it (nav, header) without unmounting it. The module's
other exports (`push`, `link`, `router` and the rest) are the real ones. An app with no router gets the
widget in place of `App`:

```bash
pnpm widget:extract --app apps/watchpost-svelte --widget src/AlertsTable.svelte \
  --route /teams/northwind/alerts --pattern /teams/:teamId/alerts \
  --api https://api.watchpost.example --out apps/watchpost-svelte/dist/cordon/alerts.html
```

SvelteKit apps are not supported yet: their routing and loading live in the framework, not in a module the
command can swap.

### Angular

An Angular app provides what its components need at the root (`bootstrapApplication(App, appConfig)` or an
NgModule): the router, `HttpClient`, TanStack Query, its own services and injection tokens. The command
starts your app as it is. Your `provideRouter(routes, ...features)` (or `RouterModule.forRoot`) gets one
route, the widget at its page, and a location kept in memory, and keeps its features, so
`withComponentInputBinding()` still hands the widget its route params as inputs. The layout around the
router outlet stays mounted but is hidden. Name the component's class after `#`:

```bash
pnpm widget:extract --app apps/watchpost-angular --widget src/app/alerts-table.ts#AlertsTable \
  --route /teams/northwind/alerts --pattern /teams/:teamId/alerts \
  --api https://api.watchpost.example --out apps/watchpost-angular/dist/cordon/alerts.html
```

An app built with the Angular CLI has no Vite config. Add `@analogjs/vite-plugin-angular` and
`@angular/build` to its devDependencies, and the command builds it with them, using the tsconfig and the
global styles listed in `angular.json` and the root element in `src/index.html`.

`--main` defaults to the first of `src/main.tsx`, `src/main.ts`, `src/main.jsx`, `src/main.js` and the
same `src/index.*` names that exists.

`apps/watchpost` is a fictional app built the usual way (React Router, React Query, Zustand, a theme
context, analytics on start-up). CI lifts its alerts table and checks in Chromium, inside a stand-in MCP
host with the host's CSP, that it renders with data at the team's route, that a withheld field is not on
the page, that a click and a filter work, that every request went to Cordon and nothing reached the
network, and that without Cordon's layer the CSP still refuses the app's own calls
(`pnpm --filter @facet/extract browser-check`). `apps/watchpost-vue` is the same product written in Vue
(vue-router, Pinia, Vue Query, a theme plugin), and `apps/watchpost-svelte` the same in Svelte
(svelte-spa-router, a store, Svelte Query, a theme context), and `apps/watchpost-angular` the same in
Angular (its router with component input binding, `HttpClient`, TanStack Query, a signal store, an
injected theme). CI runs the same checks on all three (`browser-check --app vue`, `--app svelte`,
`--app angular`).

### Check what works before you ship it

Add `--check` and the command opens the page the way an agent would (Chromium, a stand-in MCP host, the
host's CSP, no network) and reports what works and what will not, in `report.md` and `report.json`:

- whether the widget renders inside your providers, and any error it throws;
- each API call it makes, and whether Cordon can answer it: which operation of your API description it
  is (`--openapi`) and which widget or action of your manifest uses it (`--manifest`). A call in neither
  fails inside an agent;
- each button, pressed on a fresh page: the calls it makes and whether it works;
- destinations Cordon refused in the page (analytics, websockets, third-party APIs), so you know what
  does not run inside an agent;
- whether it fits the agent's frame on desktop, dark mode and phone (the fit check).

`--samples` gives sample answers by operationId or `METHOD /path`, so the check can follow what happens
after each call. The command exits with 1 when something will not work.

```bash
pnpm widget:extract --app apps/watchpost --widget src/AlertsTable.tsx#AlertsTable \
  --route /teams/northwind/alerts --pattern /teams/:teamId/alerts \
  --api https://api.watchpost.example --out apps/watchpost/dist/cordon/alerts.html \
  --check --openapi apps/watchpost/openapi.yaml --manifest apps/watchpost/cordon/manifest.yaml \
  --samples apps/watchpost/cordon/samples.json
```

On Watchpost it reports that the list and Acknowledge work, that the start-up analytics do not run inside
an agent, and that Export CSV will not work, because `alerts.csv` is not in Watchpost's API description
(the manifest was drafted from it with `pnpm manifest:generate`). CI runs it and expects exactly that.

### See every widget's check in the console

Add `--publish` with your Cordon's address, and the command also sends the report to Cordon, where the
console's Widgets page lists each lifted widget: what will not work in an agent, what needs a look, what
works, each API call and whether Cordon answers it, each button, and the earlier checks. The token goes in
`CORDON_ADMIN_TOKEN` (not on the command line), for someone who may propose rule changes
(`cordon:manifest.propose`): a person's own sign-in, or a service account in CI. `--source` says where it
ran, such as `"CI main@abc1234"`.

```bash
CORDON_ADMIN_TOKEN=… pnpm widget:extract … --check … --publish https://cordon.example.com --source "CI main@abc1234"
```

Cordon works the verdict out from the findings again, keeps each report beside the deployment-wide audit
chain and writes the check to that chain, so the history cannot be rewritten quietly. The vendor's staff
read it; a customer's admins do not. A deployment can also ship reports in its repository:
`CORDON_WIDGET_CHECK_FILES` (comma-separated paths) records each at start-up when it is new, which is how
the hosted demo shows Watchpost's check from CI.

### How Cordon answers the widget's calls

Cordon's MCP server answers `facet_http` when it knows your API description
(`CORDON_BACKEND_OPENAPI`, the same file the proxy reads). It matches each call to an operation, and
answers only the operations your manifest uses, for the signed-in person:

- a widget's list operation goes through the Render Gate, and comes back in your API's own shape
  (wrapped at `source.items` if your API wraps it), with only the fields this person may see: hidden
  fields absent, masked ones masked, fields the manifest does not list dropped;
- a widget's record lookup returns that record from the same render;
- an action's operation goes through the Action Gate with the capability Cordon minted for that record
  when it rendered the list. Executed answers 204 (or 200 with the result), an approval 202, a block
  403 with the reason;
- any other call gets 404, so there is no path from the agent to your API that the manifest does not name.

The browser check runs the lifted Watchpost table against the real chain: proxy, gates and MCP server.

Only the widget's own page can call `facet_http`. When the assistant opens the widget, Cordon puts a key
for that open view in the tool result's `_meta`; the host hands `_meta` to the page and keeps it out of
the model's context. The page sends the key with every call, and Cordon refuses a call without it, so a
model that calls the bridge itself (a host that ignores "app only") gets nothing. The extractor's network
layer does this for you; a page you write yourself does it through `createMcpAppClient(app)`, and the fit
check fails a page that calls Cordon without the key.

If a host also leaked `_meta` to the model, Cordon still could not tell a person's click in the lifted
widget from a call the model made, so an action through `facet_http` waits for a person's approval unless the manifest says the
action is safe to run that way:

```yaml
actions:
  acknowledge_alert:
    execute: { op: acknowledgeAlert }
    lifted: allow   # default: approval
```

The check also fails a widget that talks to the agent's host beyond Cordon's bridge: a chat message, an
update to the model's context, a sampling request or another tool, any of which would put text in front
of the model outside the gates. Links and downloads are flagged.


Not yet: SvelteKit, Nuxt and Analog's file-based routing need their own readers, and the generator and engine do not yet support records addressed under another record
(`/teams/{teamId}/alerts/{alertId}`).
