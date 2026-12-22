import { createContext, useContext, type ReactNode } from 'react';

// An app-level context the widget depends on. Rendering the widget alone, without it, would break.
interface Theme {
  accent: string;
  density: 'comfortable' | 'compact';
}

const ThemeContext = createContext<Theme | null>(null);

export function ThemeProvider({ accent, children }: { accent: string; children: ReactNode }) {
  return <ThemeContext.Provider value={{ accent, density: 'comfortable' }}>{children}</ThemeContext.Provider>;
}

export function useTheme(): Theme {
  const theme = useContext(ThemeContext);
  if (theme === null) throw new Error('useTheme needs <ThemeProvider>');
  return theme;
}
