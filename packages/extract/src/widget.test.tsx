// @vitest-environment happy-dom
// The proof end to end, in one process: Watchpost's real root file and AlertsTable, unchanged, lifted by
// widgetEntry into one widget. It runs inside Watchpost's own providers (React Query, its theme context,
// its store), the router opens at the team's page, and every request goes to Cordon (a stand-in here).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { watchpostGateway } from '../check/gateway';
import { widgetEntry } from './root';
import type { CordonNetwork } from './runtime';

const app = (p: string) => resolve(import.meta.dirname, '../../../apps/watchpost', p);
const tmp = (p: string) => resolve(import.meta.dirname, '../.tmp', p);

it("lifts Watchpost's alerts table into a page that reaches only Cordon", async () => {
  const gateway = watchpostGateway();
  (globalThis as unknown as { __TEST_TRANSPORT__: unknown }).__TEST_TRANSPORT__ = gateway.answer;
  mkdirSync(tmp(''), { recursive: true });
  writeFileSync(
    tmp('runtime.ts'),
    `import { installCordonNetwork } from ${JSON.stringify(resolve(import.meta.dirname, 'runtime.ts'))};
globalThis.__CORDON_NET__ = installCordonNetwork({ apiOrigins: ['https://api.watchpost.example'], transport: globalThis.__TEST_TRANSPORT__ });\n`,
  );
  const entry = widgetEntry(app('src/main.tsx'), readFileSync(app('src/main.tsx'), 'utf8'), { file: app('src/AlertsTable.tsx'), exportName: 'AlertsTable', route: '/teams/northwind/alerts', pattern: '/teams/:teamId/alerts' }, tmp('runtime.ts'));
  expect(entry.router).toBe('BrowserRouter');
  writeFileSync(tmp('entry.tsx'), entry.code);
  const mount = document.createElement('div');
  mount.id = entry.mountId;
  document.body.append(mount);

  await import(/* @vite-ignore */ tmp('entry.tsx'));

  // Rendered inside Watchpost's providers, with the team read from the route.
  expect(await screen.findByText('Alerts for northwind')).toBeTruthy();
  expect(await screen.findByText('Disk almost full')).toBeTruthy();
  // The field Cordon withheld never reached the page.
  expect(document.body.textContent).not.toContain('legacy plan');
  // Only the widget: not the app's sidebar or its other pages.
  expect(document.body.textContent).not.toContain('Settings');

  // A click goes through React Query's mutation, to Cordon, and the list refreshes.
  fireEvent.click(screen.getByRole('button', { name: 'Acknowledge Disk almost full' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Acknowledge Disk almost full' })).toBeNull());
  expect(screen.getAllByText('acknowledged')).toHaveLength(1);

  // The store works: High only hides the low alert.
  fireEvent.click(screen.getByRole('checkbox'));
  await waitFor(() => expect(screen.queryByText('Slow checkout')).toBeNull());

  // Nothing went anywhere but Cordon. The app's analytics call on start-up was refused in the page.
  const net = (globalThis as unknown as { __CORDON_NET__: CordonNetwork }).__CORDON_NET__;
  expect(net.blocked).toEqual(['https://telemetry.watchpost.example/v1/events']);
  expect(gateway.seen).toContain('POST /v1/teams/northwind/alerts/a1/acknowledge');
  expect(new Set(gateway.seen)).toEqual(new Set(['GET /v1/teams/northwind/alerts', 'POST /v1/teams/northwind/alerts/a1/acknowledge']));
});
