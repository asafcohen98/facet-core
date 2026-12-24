import { inject, type App, type InjectionKey } from 'vue';

// An app-level plugin the widget depends on. Rendering the widget alone, without it, would break.
export interface Theme {
  accent: string;
  density: 'comfortable' | 'compact';
}

const THEME: InjectionKey<Theme> = Symbol('theme');

export const theme = {
  install(app: App, options: { accent: string }) {
    app.provide(THEME, { accent: options.accent, density: 'comfortable' });
  },
};

export function useTheme(): Theme {
  const t = inject(THEME, null);
  if (t === null) throw new Error('useTheme needs the theme plugin');
  return t;
}
