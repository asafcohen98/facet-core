import type { Routes } from '@angular/router';
import { AlertsTable } from './alerts-table';
import { Placeholder } from './placeholder';

export const routes: Routes = [
  { path: 'teams/:teamId/alerts', component: AlertsTable },
  { path: 'settings', component: Placeholder },
  { path: '**', component: Placeholder },
];
