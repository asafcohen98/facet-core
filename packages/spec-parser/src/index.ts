/** OpenAPI 3.0 / 3.1 → Facet resource model (lists, details, actions, field kinds). */
export { parseSpec, SpecError, DESTRUCTIVE_VERBS, findItems, firstSentence } from './parse';
export { humanize, singularize, fieldKind, flattenFields } from './fields';
export { SchemaResolver, resolvePointer, type Schema } from './schema';
export * from './types';
