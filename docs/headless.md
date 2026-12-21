# Keep your own components (headless)

Your app already has its components, such as an `AlertsTable` or an `InvoiceList`, in React, Vue, Angular
or anything else. You keep them. Cordon only changes where they get their data and where a click goes:

- **The rows** come from Cordon for the person signed in, already through the Render Gate. A field their
  role may not see is not in the data at all. A masked field arrives masked.
- **The buttons**: each row lists only the actions this person may take now. Show a button when its
  action is listed, hide it otherwise.
- **The click** goes through Cordon's Action Gate with `act(rowId, actionId, input)`, which checks
  everything again and returns `executed`, `pending_approval`, `blocked` or `failed`.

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
