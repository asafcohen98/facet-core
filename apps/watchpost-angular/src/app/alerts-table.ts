import { Component, computed, inject, input, signal } from '@angular/core';
import { injectMutation, injectQuery, QueryClient } from '@tanstack/angular-query';
import { AlertsApi } from './alerts-api';
import { Filters } from './filters';
import { THEME } from './theme';

// The widget: needs the router (team from the URL, as an input), TanStack Query over HttpClient (data and
// a mutation), the store (filter) and the app's injected theme.
@Component({
  selector: 'wp-alerts-table',
  template: `
    @if (alerts.isPending()) {
      <p class="wp-empty">Loading alerts…</p>
    } @else if (alerts.isError()) {
      <p role="alert" class="wp-empty wp-error">Could not load alerts.</p>
    } @else {
      <section data-watchpost-widget="alerts" class="wp-card" [style.border-top-color]="theme.accent">
        <header class="wp-head">
          <h2>
            Alerts for {{ teamId() }}
            <span class="wp-count">{{ open() }} open</span>
          </h2>
          <div class="wp-tools">
            <label class="wp-toggle">
              <input type="checkbox" [checked]="filters.highOnly()" (change)="filters.toggleHighOnly()" />
              <span class="wp-box" aria-hidden="true"></span>
              High only
            </label>
            <button type="button" class="wp-btn" (click)="onExport()">Export CSV</button>
          </div>
        </header>
        @if (rows().length === 0) {
          <p class="wp-empty">No alerts to show.</p>
        } @else {
          <div class="wp-table-wrap">
            <table class="wp-table">
              <thead>
                <tr>
                  <th>Alert</th>
                  <th>Severity</th>
                  <th>Status</th>
                  <th class="wp-col-note">Note</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                @for (a of rows(); track a.id) {
                  <tr>
                    <td class="wp-title">{{ a.title }}</td>
                    <td class="wp-sev-cell"><span [class]="'wp-pill wp-sev-' + a.severity">{{ a.severity }}</span></td>
                    <td class="wp-status-cell">
                      <span [class]="a.status === 'open' ? 'wp-status wp-status-open' : 'wp-status'">{{ a.status }}</span>
                    </td>
                    <td class="wp-col-note wp-note">{{ a.internal_note ?? '—' }}</td>
                    <td class="wp-action">
                      @if (a.status === 'open') {
                        <button
                          type="button"
                          class="wp-btn wp-btn-primary"
                          [attr.aria-label]="'Acknowledge ' + a.title"
                          [disabled]="ack.isPending()"
                          (click)="ack.mutate(a.id)"
                        >
                          Acknowledge
                        </button>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
        @if (exported() !== '' || ack.isError()) {
          <footer class="wp-foot">
            @if (exported() !== '') {
              <span role="status">{{ exported() }}</span>
            }
            @if (ack.isError()) {
              <span role="alert" class="wp-error">Could not acknowledge that alert.</span>
            }
          </footer>
        }
      </section>
    }
  `,
})
export class AlertsTable {
  readonly teamId = input('');
  protected readonly theme = inject(THEME);
  protected readonly filters = inject(Filters);
  private readonly api = inject(AlertsApi);
  private readonly qc = inject(QueryClient);

  protected readonly alerts = injectQuery(() => ({ queryKey: ['alerts', this.teamId()], queryFn: () => this.api.list(this.teamId()) }));
  protected readonly ack = injectMutation(() => ({
    mutationFn: (id: string) => this.api.acknowledge(id),
    onSuccess: () => this.qc.invalidateQueries({ queryKey: ['alerts', this.teamId()] }),
  }));
  protected readonly exported = signal('');
  protected readonly rows = computed(() => (this.alerts.data() ?? []).filter((a) => !this.filters.highOnly() || a.severity === 'high'));
  protected readonly open = computed(() => (this.alerts.data() ?? []).filter((a) => a.status === 'open').length);

  protected onExport(): void {
    this.api.exportCsv(this.teamId()).then(
      (csv) => this.exported.set(`Exported ${String(csv.split('\n').length - 1)} alerts.`),
      () => this.exported.set('Export failed.'),
    );
  }
}
