// Watchpost's API client, written the usual way: absolute URLs to its own API, no knowledge of Cordon.
export const API = 'https://api.watchpost.example';

export interface Alert {
  id: string;
  title: string;
  severity: 'low' | 'high';
  status: 'open' | 'acknowledged';
  internal_note?: string;
}

export async function listAlerts(teamId: string): Promise<Alert[]> {
  const res = await fetch(`${API}/v1/teams/${encodeURIComponent(teamId)}/alerts`);
  if (!res.ok) throw new Error(`alerts ${String(res.status)}`);
  return ((await res.json()) as { data: Alert[] }).data;
}

export async function acknowledge(teamId: string, id: string): Promise<void> {
  const res = await fetch(`${API}/v1/teams/${encodeURIComponent(teamId)}/alerts/${encodeURIComponent(id)}/acknowledge`, { method: 'POST' });
  if (!res.ok) throw new Error(`acknowledge ${String(res.status)}`);
}
