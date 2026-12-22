// Watchpost live in an AI assistant: the public demo of a lifted widget. One process runs Watchpost's API
// (fictional, in memory), Cordon's proxy with its Render and Action Gates over it, and Cordon's MCP server,
// whose Alerts tool shows Watchpost's own AlertsTable, lifted by `pnpm widget:extract`, with every API call
// it makes answered through the gates.
//
// There is no sign-in: anyone who adds the connector is one of the demo company's fictional people, Sam
// (support) by default, or another through `?as=` on the connector URL. The data is fictional and resets
// when the process restarts.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PayloadCache, buildServer } from '@facet/mcp-apps';
import { watchpostBackend, watchpostStack, type Alert } from '../check/cordon';

const html = readFileSync(process.env.WATCHPOST_WIDGET_HTML ?? fileURLToPath(new URL('../../../apps/watchpost/dist/cordon/alerts.html', import.meta.url)), 'utf8');

const alerts: Alert[] = [
  { id: 'a1', title: 'Disk almost full on db-2', severity: 'high', status: 'open', internal_note: 'Customer is on a legacy plan' },
  { id: 'a2', title: 'Slow checkout in EU', severity: 'low', status: 'open', internal_note: 'Escalated by sales' },
  { id: 'a3', title: 'Payment webhook failures', severity: 'high', status: 'open', internal_note: 'Same bug as last March' },
  { id: 'a4', title: 'Certificate expires in 9 days', severity: 'medium', status: 'open', internal_note: 'Renewal owned by IT' },
  { id: 'a5', title: 'Queue backlog over 10k', severity: 'medium', status: 'acknowledged', internal_note: 'Expected during the import' },
];
const { manifest, backend, tokenFor, proxyClient, http } = await watchpostStack(watchpostBackend(alerts));

/** Who a caller is, by `?as=`: the demo company's people, each with their own role. */
const PEOPLE: Readonly<Record<string, string>> = { sam: 'sam@northwind', vera: 'vera@northwind', fiona: 'fiona@northwind' };
const tokens = new Map<string, string>();
const refresh = async () => {
  for (const [name, id] of Object.entries(PEOPLE)) tokens.set(name, await tokenFor(id));
};
await refresh();
// Demo tokens last an hour.
setInterval(() => void refresh(), 50 * 60_000).unref();
// Acknowledged alerts open again after a while, so the next visitor has something to press.
setInterval(() => {
  for (const a of backend.alerts) if (a.id !== 'a5') a.status = 'open';
}, 20 * 60_000).unref();

const app = buildServer({ logger: true }, {
  // CORDON_VIEW_SECRET: the same on every instance, so a widget opened on one can call another.
  deps: { manifest, proxy: proxyClient, cache: new PayloadCache(Date.now, process.env.CORDON_VIEW_SECRET), appHtml: () => html, http },
  allowedOrigins: [],
  anonymous: (req) => {
    const as = (req.query as { as?: unknown } | undefined)?.as;
    return tokens.get(typeof as === 'string' && as in PEOPLE ? as : 'sam');
  },
});
app.get('/', async (_req, reply) => reply.type('text/plain; charset=utf-8').send([
  'Watchpost (fictional) alerts, lifted into an AI assistant by Cordon.',
  '',
  'Add this server as a custom connector in Claude, with no sign-in:',
  '  /mcp            as Sam (support): sees the alerts and can acknowledge them',
  '  /mcp?as=vera    as Vera (viewer): sees the alerts; Cordon refuses her Acknowledge',
  '  /mcp?as=fiona   as Fiona (finance manager)',
  '',
  'Then ask: "Show me Northwind\'s alerts".',
].join('\n')));
await app.listen({ host: process.env.MCP_HOST ?? '127.0.0.1', port: Number(process.env.PORT ?? '4300') });
