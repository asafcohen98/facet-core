/**
 * Halvard UI: the fictional vendor's own component library, built on IBM Carbon.
 * Prop names follow Halvard's UI conventions, not its API's field names, on purpose:
 * mapping between the two is Facet's job (M4).
 *
 * Consumers import Carbon's CSS once: `import '@carbon/styles/css/styles.css'`.
 */
export { HostsTable, type HostRow, type HostsTableProps } from './components/HostsTable';
export { AlertFeed, type AlertItem, type AlertLevel, type AlertFeedProps } from './components/AlertFeed';
export { RiskCard, type RiskCardProps } from './components/RiskCard';
export { ActionButton, type ActionButtonProps } from './components/ActionButton';
export { formatRelative, riskBand, type RiskBand } from './format';
