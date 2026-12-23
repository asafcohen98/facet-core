import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useParams } from 'react-router';
import { acknowledge, exportCsv, listAlerts } from './api';
import { useFilters } from './store';
import { useTheme } from './theme';

// The widget: needs the router (team from the URL), React Query (data and a mutation), the store
// (filter) and the app's theme context.
export function AlertsTable() {
  const { teamId = '' } = useParams();
  const theme = useTheme();
  const { highOnly, toggleHighOnly } = useFilters();
  const qc = useQueryClient();
  const alerts = useQuery({ queryKey: ['alerts', teamId], queryFn: () => listAlerts(teamId) });
  const ack = useMutation({
    mutationFn: (id: string) => acknowledge(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['alerts', teamId] }),
  });

  const [exported, setExported] = useState('');
  const onExport = () => {
    exportCsv(teamId).then(
      (csv) => setExported(`Exported ${String(csv.split('\n').length - 1)} alerts.`),
      () => setExported('Export failed.'),
    );
  };

  if (alerts.isPending) return <p className="wp-empty">Loading alerts…</p>;
  if (alerts.isError) return <p role="alert" className="wp-empty wp-error">Could not load alerts.</p>;
  const rows = alerts.data.filter((a) => !highOnly || a.severity === 'high');
  const open = alerts.data.filter((a) => a.status === 'open').length;
  return (
    <section data-watchpost-widget="alerts" className="wp-card" style={{ borderTopColor: theme.accent }}>
      <header className="wp-head">
        <h2>
          Alerts for {teamId}
          <span className="wp-count">{open} open</span>
        </h2>
        <div className="wp-tools">
          <label className="wp-toggle">
            <input type="checkbox" checked={highOnly} onChange={toggleHighOnly} />
            <span className="wp-box" aria-hidden="true" />
            High only
          </label>
          <button type="button" className="wp-btn" onClick={onExport}>
            Export CSV
          </button>
        </div>
      </header>
      {rows.length === 0 ? (
        <p className="wp-empty">No alerts to show.</p>
      ) : (
        <div className="wp-table-wrap">
          <table className="wp-table">
            <thead>
              <tr>
                <th>Alert</th>
                <th>Severity</th>
                <th>Status</th>
                <th className="wp-col-note">Note</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td className="wp-title">{a.title}</td>
                  <td className="wp-sev-cell">
                    <span className={`wp-pill wp-sev-${a.severity}`}>{a.severity}</span>
                  </td>
                  <td className="wp-status-cell">
                    <span className={a.status === 'open' ? 'wp-status wp-status-open' : 'wp-status'}>{a.status}</span>
                  </td>
                  <td className="wp-col-note wp-note">{a.internal_note ?? '—'}</td>
                  <td className="wp-action">
                    {a.status === 'open' ? (
                      <button type="button" className="wp-btn wp-btn-primary" aria-label={`Acknowledge ${a.title}`} disabled={ack.isPending} onClick={() => ack.mutate(a.id)}>
                        Acknowledge
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {exported === '' && !ack.isError ? null : (
        <footer className="wp-foot">
          {exported === '' ? null : <span role="status">{exported}</span>}
          {ack.isError ? <span role="alert" className="wp-error">Could not acknowledge that alert.</span> : null}
        </footer>
      )}
    </section>
  );
}
