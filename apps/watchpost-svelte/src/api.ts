// Watchpost's API client (the Svelte edition shares it with the React one), written the usual way: absolute URLs to its own API, no knowledge of Cordon.
export const API = 'https://api.watchpost.example';

export interface Alert {
  id: string;
  title: string;
  severity: 'low' | 'medium' | 'high';
  status: 'open' | 'acknowledged';
  internal_note?: string;
}

export async function listAlerts(teamId: string): Promise<Alert[]> {
  const res = await fetch(`${API}/v1/teams/${encodeURIComponent(teamId)}/alerts`);
  if (!res.ok) throw new Error(`alerts ${String(res.status)}`);
  return ((await res.json()) as { data: Alert[] }).data;
}

export async function acknowledge(id: string): Promise<void> {
  const res = await fetch(`${API}/v1/alerts/${encodeURIComponent(id)}/acknowledge`, { method: 'POST' });
  if (!res.ok) throw new Error(`acknowledge ${String(res.status)}`);
}

/** A CSV export that the API description does not mention (see openapi.yaml). */
export async function exportCsv(teamId: string): Promise<string> {
  const res = await fetch(`${API}/v1/teams/${encodeURIComponent(teamId)}/alerts.csv`);
  if (!res.ok) throw new Error(`export ${String(res.status)}`);
  return res.text();
}
