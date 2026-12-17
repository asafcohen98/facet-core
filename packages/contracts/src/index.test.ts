import { describe, expect, it } from 'vitest';
import { packageInfo } from './index';

describe('@facet/contracts', () => {
  it('exposes package info', () => {
    expect(packageInfo.name).toBe('@facet/contracts');
  });
});
