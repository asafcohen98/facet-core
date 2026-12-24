import { h } from 'vue';
import { createRouter, createWebHistory } from 'vue-router';
import AlertsTable from './AlertsTable.vue';

// The whole product's pages. Cordon lifts only the alerts table.
export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/teams/:teamId/alerts', component: AlertsTable },
    { path: '/settings', component: { render: () => h('p', 'Settings') } },
    { path: '/:rest(.*)*', component: { render: () => h('p', 'Pick a page') } },
  ],
});
