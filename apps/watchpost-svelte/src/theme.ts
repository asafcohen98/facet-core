import { getContext, setContext } from 'svelte';

// An app-level context the widget depends on. Rendering the widget alone, without it, would break.
export interface Theme {
  accent: string;
  density: 'comfortable' | 'compact';
}

const KEY = Symbol('theme');

export function provideTheme(accent: string): void {
  setContext(KEY, { accent, density: 'comfortable' } satisfies Theme);
}

export function useTheme(): Theme {
  const t = getContext<Theme | undefined>(KEY);
  if (t === undefined) throw new Error('useTheme needs provideTheme in an ancestor');
  return t;
}
