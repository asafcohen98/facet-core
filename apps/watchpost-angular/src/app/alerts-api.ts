import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { firstValueFrom } from 'rxjs';

// Watchpost's API client, written the usual Angular way (HttpClient): absolute URLs to its own API, no
// knowledge of Cordon.
export const API = 'https://api.watchpost.example';

export interface Alert {
  id: string;
  title: string;
  severity: 'low' | 'medium' | 'high';
  status: 'open' | 'acknowledged';
  internal_note?: string;
}

@Injectable({ providedIn: 'root' })
export class AlertsApi {
  private readonly http = inject(HttpClient);

  async list(teamId: string): Promise<Alert[]> {
    const res = await firstValueFrom(this.http.get<{ data: Alert[] }>(`${API}/v1/teams/${encodeURIComponent(teamId)}/alerts`));
    return res.data;
  }

  async acknowledge(id: string): Promise<void> {
    await firstValueFrom(this.http.post(`${API}/v1/alerts/${encodeURIComponent(id)}/acknowledge`, null));
  }

  /** A CSV export that the API description does not mention (see openapi.yaml). */
  exportCsv(teamId: string): Promise<string> {
    return firstValueFrom(this.http.get(`${API}/v1/teams/${encodeURIComponent(teamId)}/alerts.csv`, { responseType: 'text' }));
  }
}
