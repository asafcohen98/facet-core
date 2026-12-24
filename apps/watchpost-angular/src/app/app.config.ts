import { provideHttpClient } from '@angular/common/http';
import type { ApplicationConfig } from '@angular/core';
import { provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query';
import { routes } from './app.routes';
import { provideTheme } from './theme';

// Everything the app's components depend on, provided once at the root, the usual Angular way.
export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideRouter(routes, withComponentInputBinding()),
    provideHttpClient(),
    provideTanStackQuery(() => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })),
    provideTheme('#0f766e'),
  ],
};
