/** Contract sync (M4b): diff spec and component contracts, re-map affected bindings, version elements. */
export { diffSpecs, diffContracts, fieldSimilarity, RENAME_THRESHOLD, type Change } from './diff';
export { syncPair, translate, describe, type PairOutcome, type ReviewItem } from './sync';
export { syncUpstream, type SyncInput, type SyncResult, type ElementOutcome } from './upstream';
