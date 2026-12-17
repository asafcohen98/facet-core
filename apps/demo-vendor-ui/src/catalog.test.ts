import { describe, expect, it } from 'vitest';
import { components } from './catalog';

describe('demo vendor component catalog', () => {
  it('lists the four planned components', () => {
    expect(components).toEqual(['HostsTable', 'AlertFeed', 'RiskCard', 'ActionButton']);
  });
});
