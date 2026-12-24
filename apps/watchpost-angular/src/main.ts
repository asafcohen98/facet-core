import { bootstrapApplication } from '@angular/platform-browser';
import { App } from './app/app';
import { appConfig } from './app/app.config';
import { track } from './telemetry';
import './styles.css';

track('app_loaded');

bootstrapApplication(App, appConfig).catch((err: unknown) => {
  console.error(err);
});
