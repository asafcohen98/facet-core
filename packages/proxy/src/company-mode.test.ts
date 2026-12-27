// A company install never starts on the demo's made-up people because one setting was missed.
import { describe, expect, it } from 'vitest';
import { assertCompanyMode } from './providers';

describe('company mode at start-up', () => {
  it('stops a company install (FACET_DEMO=0) whose sign-in is still the demo', () => {
    expect(() => assertCompanyMode({ FACET_DEMO: '0' })).toThrow(/CORDON_IDENTITY_PROVIDER=oidc/);
    expect(() => assertCompanyMode({ FACET_DEMO: '0', CORDON_POLICY_PROVIDER: 'opa', CORDON_FLAG_PROVIDER: 'http' })).toThrow(/sign-in is still the demo/);
  });

  it('starts a company install with its own sign-in, and the demo as before', () => {
    expect(() => assertCompanyMode({ FACET_DEMO: '0', CORDON_IDENTITY_PROVIDER: 'oidc' })).not.toThrow();
    expect(() => assertCompanyMode({ FACET_DEMO: '0', FACET_AUTH: 'oidc' })).not.toThrow();
    expect(() => assertCompanyMode({})).not.toThrow();
    expect(() => assertCompanyMode({ FACET_DEMO: '1' })).not.toThrow();
  });
});
