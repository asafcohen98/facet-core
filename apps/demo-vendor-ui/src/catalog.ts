/** Components the fictional vendor ships (built in M1). */
export const components = ['HostsTable', 'AlertFeed', 'RiskCard', 'ActionButton'] as const;
export type ComponentName = (typeof components)[number];
