import { describe, expect, it } from 'vitest';
import { packageInfo } from './index';

describe('@facet/sync', () => {
  it('exposes package info', () => {
    expect(packageInfo.name).toBe('@facet/sync');
  });
});
