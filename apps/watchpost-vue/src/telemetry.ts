// Analytics that fires when the app loads, as real apps do. Inside an agent it must not get out.
export function track(event: string): void {
  void fetch('https://telemetry.watchpost.example/v1/events', { method: 'POST', body: JSON.stringify({ event }) }).catch(() => undefined);
}
