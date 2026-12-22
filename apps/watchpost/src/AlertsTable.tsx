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

  if (alerts.isPending) return <p>Loading alerts…</p>;
  if (alerts.isError) return <p role="alert">Could not load alerts.</p>;
  const rows = alerts.data.filter((a) => !highOnly || a.severity === 'high');
  return (
    <section data-watchpost-widget="alerts" style={{ borderTop: `2px solid ${theme.accent}` }}>
      <header>
        <h2>Alerts for {teamId}</h2>
        <label>
          <input type="checkbox" checked={highOnly} onChange={toggleHighOnly} /> High only
        </label>
        <button type="button" onClick={onExport}>
          Export CSV
        </button>
        {exported === '' ? null : <span role="status">{exported}</span>}
      </header>
      <table>
        <thead>
          <tr>
            <th>Alert</th>
            <th>Severity</th>
            <th>Status</th>
            <th>Note</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id}>
              <td>{a.title}</td>
              <td>{a.severity}</td>
              <td>{a.status}</td>
              <td>{a.internal_note ?? '—'}</td>
              <td>
                {a.status === 'open' ? (
                  <button type="button" disabled={ack.isPending} onClick={() => ack.mutate(a.id)}>
                    Acknowledge {a.title}
                  </button>
                ) : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
