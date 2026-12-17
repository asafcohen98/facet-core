import { describe, expect, it } from 'vitest';
import { packageInfo } from './index';

describe('@facet/mapper', () => {
  it('exposes package info', () => {
    expect(packageInfo.name).toBe('@facet/mapper');
  });
});
