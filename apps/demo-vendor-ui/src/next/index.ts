/**
 * Halvard UI 1.1.0, the library's scripted next release (M4b): HostsTable rows renamed `name` → `label`.
 * Everything else is unchanged from 1.0.0. Facet re-syncs the mapping; no embed code changes.
 */
export { HostsTable, type HostRow, type HostsTableProps } from './HostsTable';
export { AlertFeed, type AlertItem, type AlertLevel, type AlertFeedProps } from '../components/AlertFeed';
export { RiskCard, type RiskCardProps } from '../components/RiskCard';
export { ActionButton, type ActionButtonProps } from '../components/ActionButton';
export { formatRelative, riskBand, type RiskBand } from '../format';

export const LIBRARY_VERSION = '1.1.0';
