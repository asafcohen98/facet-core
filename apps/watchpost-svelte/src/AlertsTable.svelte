<script lang="ts">
  import { createMutation, createQuery, useQueryClient } from '@tanstack/svelte-query';
  import { acknowledge, exportCsv, listAlerts } from './api';
  import { highOnly, toggleHighOnly } from './store';
  import { useTheme } from './theme';

  // The widget: needs the router (team from the URL), Svelte Query (data and a mutation), the store
  // (filter) and the app's theme context.
  let { params = {} }: { params?: { teamId?: string } } = $props();
  const teamId = $derived(params.teamId ?? '');
  const theme = useTheme();
  const qc = useQueryClient();
  const alerts = createQuery(() => ({ queryKey: ['alerts', teamId], queryFn: () => listAlerts(teamId) }));
  const ack = createMutation(() => ({
    mutationFn: (id: string) => acknowledge(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['alerts', teamId] }),
  }));

  let exported = $state('');
  const onExport = () => {
    exportCsv(teamId).then(
      (csv) => (exported = `Exported ${String(csv.split('\n').length - 1)} alerts.`),
      () => (exported = 'Export failed.'),
    );
  };

  const rows = $derived((alerts.data ?? []).filter((a) => !$highOnly || a.severity === 'high'));
  const open = $derived((alerts.data ?? []).filter((a) => a.status === 'open').length);
</script>

{#if alerts.isPending}
  <p class="wp-empty">Loading alerts…</p>
{:else if alerts.isError}
  <p role="alert" class="wp-empty wp-error">Could not load alerts.</p>
{:else}
  <section data-watchpost-widget="alerts" class="wp-card" style:border-top-color={theme.accent}>
    <header class="wp-head">
      <h2>
        Alerts for {teamId}
        <span class="wp-count">{open} open</span>
      </h2>
      <div class="wp-tools">
        <label class="wp-toggle">
          <input type="checkbox" checked={$highOnly} onchange={toggleHighOnly} />
          <span class="wp-box" aria-hidden="true"></span>
          High only
        </label>
        <button type="button" class="wp-btn" onclick={onExport}>Export CSV</button>
      </div>
    </header>
    {#if rows.length === 0}
      <p class="wp-empty">No alerts to show.</p>
    {:else}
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
            {#each rows as a (a.id)}
              <tr>
                <td class="wp-title">{a.title}</td>
                <td class="wp-sev-cell"><span class="wp-pill wp-sev-{a.severity}">{a.severity}</span></td>
                <td class="wp-status-cell">
                  <span class={a.status === 'open' ? 'wp-status wp-status-open' : 'wp-status'}>{a.status}</span>
                </td>
                <td class="wp-col-note wp-note">{a.internal_note ?? '—'}</td>
                <td class="wp-action">
                  {#if a.status === 'open'}
                    <button
                      type="button"
                      class="wp-btn wp-btn-primary"
                      aria-label="Acknowledge {a.title}"
                      disabled={ack.isPending}
                      onclick={() => ack.mutate(a.id)}
                    >
                      Acknowledge
                    </button>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
    {#if exported !== '' || ack.isError}
      <footer class="wp-foot">
        {#if exported !== ''}<span role="status">{exported}</span>{/if}
        {#if ack.isError}<span role="alert" class="wp-error">Could not acknowledge that alert.</span>{/if}
      </footer>
    {/if}
  </section>
{/if}
