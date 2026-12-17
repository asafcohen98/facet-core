/** DTCG design tokens → Mantine theme, ECharts theme, CSS variables. The only customisation surface. */
import facetDoc from '../tokens/facet.tokens.json' with { type: 'json' };
import halvardDoc from '../tokens/halvard.tokens.json' with { type: 'json' };
import { resolveTokens, type FacetTokens } from './tokens';

export { resolveTokens, TOKEN_PATHS, type FacetTokens } from './tokens';
export { TokenError, flatten } from './dtcg';
export { contrast, luminance, mix, ramp } from './color';
export { toCssText, toCssVariables, toEChartsTheme, toMantineCssVariablesResolver, toMantineTheme } from './generate';

/** Token files shipped with Facet: its neutral default, and the fictional Halvard brand. */
export const tokenSets: Readonly<Record<'facet' | 'halvard', FacetTokens>> = {
  facet: resolveTokens(facetDoc),
  halvard: resolveTokens(halvardDoc),
};
export const tokenDocuments = { facet: facetDoc, halvard: halvardDoc } as const;
