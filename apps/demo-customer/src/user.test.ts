import { describe, expect, it } from 'vitest';
import { currentUser, fixedNow, requestedVersion } from './user';

describe('dev sign-in switch', () => {
  it('defaults to the analyst and accepts only known users', () => {
    expect(currentUser('')).toBe('analyst');
    expect(currentUser('?as=soc-lead')).toBe('soc-lead');
    expect(currentUser('?as=admin')).toBe('analyst');
    expect(fixedNow('?now=1700000000000')).toBe(1_700_000_000_000);
    expect(fixedNow('?now=soon')).toBeUndefined();
    expect(requestedVersion('?version=current')).toBe('current');
    expect(requestedVersion('?version=1.0.0')).toBe('1.0.0');
    expect(requestedVersion('?version=../x')).toBeUndefined();
  });
});
