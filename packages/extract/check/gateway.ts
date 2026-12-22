// A stand-in for Cordon's side of facet_http, for Watchpost's API: it answers the alerts list and the
// acknowledge action, and drops internal_note the way Cordon's Render Gate withholds a field the person
// may not see. Used by the tests and the browser check; the real gate is Cordon's MCP server.
import type { CordonRequest, CordonResponse } from '../src/runtime';

interface Alert {
  id: string;
  title: string;
  severity: 'low' | 'high';
  status: 'open' | 'acknowledged';
  internal_note: string;
}

export function watchpostGateway() {
  const alerts: Alert[] = [
    { id: 'a1', title: 'Disk almost full', severity: 'high', status: 'open', internal_note: 'Customer is on a legacy plan' },
    { id: 'a2', title: 'Slow checkout', severity: 'low', status: 'open', internal_note: 'Escalated by sales' },
  ];
  const seen: string[] = [];
  const json = (status: number, body: unknown): CordonResponse => ({ status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const answer = async (req: CordonRequest): Promise<CordonResponse> => {
    seen.push(`${req.method} ${req.path}`);
    const list = /^\/v1\/teams\/([^/]+)\/alerts$/.exec(req.path);
    if (req.method === 'GET' && list?.[1] === 'northwind') {
      return json(200, { data: alerts.map(({ internal_note: _withheld, ...shown }) => shown) });
    }
    const ack = /^\/v1\/teams\/northwind\/alerts\/([^/]+)\/acknowledge$/.exec(req.path);
    if (req.method === 'POST' && ack !== null) {
      const a = alerts.find((x) => x.id === ack[1]);
      if (a === undefined) return json(404, { error: 'no such alert' });
      a.status = 'acknowledged';
      return { status: 204 };
    }
    return json(404, { error: `Cordon has no mapping for ${req.method} ${req.path}` });
  };
  return { answer, seen };
}
