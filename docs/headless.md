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
