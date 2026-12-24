<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import { acknowledge, exportCsv, listAlerts } from './api';
import { useFilters } from './store';
import { useTheme } from './theme';

// The widget: needs the router (team from the URL), Vue Query (data and a mutation), the Pinia store
// (filter) and the app's theme plugin.
const route = useRoute();
const teamId = computed(() => String(route.params.teamId ?? ''));
const theme = useTheme();
const filters = useFilters();
const qc = useQueryClient();
const alerts = useQuery({ queryKey: ['alerts', teamId], queryFn: () => listAlerts(teamId.value) });
const ack = useMutation({
  mutationFn: (id: string) => acknowledge(id),
  onSuccess: () => qc.invalidateQueries({ queryKey: ['alerts', teamId] }),
});

const exported = ref('');
const onExport = () => {
  exportCsv(teamId.value).then(
    (csv) => (exported.value = `Exported ${String(csv.split('\n').length - 1)} alerts.`),
    () => (exported.value = 'Export failed.'),
  );
};

const rows = computed(() => (alerts.data.value ?? []).filter((a) => !filters.highOnly || a.severity === 'high'));
const open = computed(() => (alerts.data.value ?? []).filter((a) => a.status === 'open').length);
</script>

<template>
  <p v-if="alerts.isPending.value" class="wp-empty">Loading alerts…</p>
  <p v-else-if="alerts.isError.value" role="alert" class="wp-empty wp-error">Could not load alerts.</p>
  <section v-else data-watchpost-widget="alerts" class="wp-card" :style="{ borderTopColor: theme.accent }">
    <header class="wp-head">
      <h2>
        Alerts for {{ teamId }}
        <span class="wp-count">{{ open }} open</span>
      </h2>
      <div class="wp-tools">
        <label class="wp-toggle">
          <input type="checkbox" :checked="filters.highOnly" @change="filters.toggleHighOnly()" />
          <span class="wp-box" aria-hidden="true" />
          High only
        </label>
        <button type="button" class="wp-btn" @click="onExport">Export CSV</button>
      </div>
    </header>
    <p v-if="rows.length === 0" class="wp-empty">No alerts to show.</p>
    <div v-else class="wp-table-wrap">
      <table class="wp-table">
        <thead>
          <tr>
            <th>Alert</th>
            <th>Severity</th>
            <th>Status</th>
            <th class="wp-col-note">Note</th>
            <th />
          </tr>
        </thead>
        <tbody>
          <tr v-for="a in rows" :key="a.id">
            <td class="wp-title">{{ a.title }}</td>
            <td class="wp-sev-cell"><span :class="`wp-pill wp-sev-${a.severity}`">{{ a.severity }}</span></td>
            <td class="wp-status-cell">
              <span :class="a.status === 'open' ? 'wp-status wp-status-open' : 'wp-status'">{{ a.status }}</span>
            </td>
            <td class="wp-col-note wp-note">{{ a.internal_note ?? '—' }}</td>
            <td class="wp-action">
              <button
                v-if="a.status === 'open'"
                type="button"
                class="wp-btn wp-btn-primary"
                :aria-label="`Acknowledge ${a.title}`"
                :disabled="ack.isPending.value"
                @click="ack.mutate(a.id)"
              >
                Acknowledge
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <footer v-if="exported !== '' || ack.isError.value" class="wp-foot">
      <span v-if="exported !== ''" role="status">{{ exported }}</span>
      <span v-if="ack.isError.value" role="alert" class="wp-error">Could not acknowledge that alert.</span>
    </footer>
  </section>
</template>
