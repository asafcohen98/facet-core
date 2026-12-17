import { describe, expect, it } from 'vitest';
import { packageInfo } from './index';

describe('@facet/spec-parser', () => {
  it('exposes package info', () => {
    expect(packageInfo.name).toBe('@facet/spec-parser');
  });
});
