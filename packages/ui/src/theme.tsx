// One provider turns a token set into a fully themed element: Mantine theme, Mantine's own
// surface variables, `--facet-*` variables and the ECharts theme all come from the same tokens.
import { MantineProvider, mergeThemeOverrides } from '@mantine/core';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { toMantineCssVariablesResolver, toMantineTheme, type FacetTokens } from '@facet/tokens';

const TokensContext = createContext<FacetTokens | undefined>(undefined);

export function useFacetTokens(): FacetTokens {
  const t = useContext(TokensContext);
  if (t === undefined) throw new Error('Facet elements must be inside <FacetThemeProvider>.');
  return t;
}

export interface FacetThemeProviderProps {
  readonly tokens: FacetTokens;
  readonly children: ReactNode;
  /** Where Mantine writes its CSS variables. `:host` inside a shadow root. */
  readonly cssVariablesSelector?: string;
  /** Root element for the colour-scheme attribute (a shadow root host). */
  readonly getRootElement?: () => HTMLElement | undefined;
  /** Where popovers, tooltips and modals render. Inside the element's shadow root, so they stay styled and never leak into the host page. */
  readonly portalTarget?: HTMLElement;
}

export function FacetThemeProvider({ tokens, children, cssVariablesSelector, getRootElement, portalTarget }: FacetThemeProviderProps): ReactNode {
  const theme = useMemo(
    () => (portalTarget === undefined ? toMantineTheme(tokens) : mergeThemeOverrides(toMantineTheme(tokens), { components: { Portal: { defaultProps: { target: portalTarget } } } })),
    [tokens, portalTarget],
  );
  const resolver = useMemo(() => toMantineCssVariablesResolver(tokens), [tokens]);
  return (
    <TokensContext.Provider value={tokens}>
      <MantineProvider
        theme={theme}
        cssVariablesResolver={resolver}
        forceColorScheme={tokens.colorScheme}
        {...(cssVariablesSelector === undefined ? {} : { cssVariablesSelector })}
        {...(getRootElement === undefined ? {} : { getRootElement })}
      >
        {children}
      </MantineProvider>
    </TokensContext.Provider>
  );
}
