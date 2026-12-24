import AlertsTable from './AlertsTable.svelte';
import Placeholder from './Placeholder.svelte';

// The whole product's pages. Cordon lifts only the alerts table.
export const routes = {
  '/teams/:teamId/alerts': AlertsTable,
  '/settings': Placeholder,
  '*': Placeholder,
};
