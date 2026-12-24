import { InjectionToken, type Provider } from '@angular/core';

// An app-level dependency the widget injects. Rendering the widget alone, without it, would break.
export interface Theme {
  accent: string;
  density: 'comfortable' | 'compact';
}

export const THEME = new InjectionToken<Theme>('theme');

export function provideTheme(accent: string): Provider {
  return { provide: THEME, useValue: { accent, density: 'comfortable' } satisfies Theme };
}
