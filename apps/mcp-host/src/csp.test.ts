import { describe, expect, it } from 'vitest';
import { appCsp, withCsp } from './csp';

describe('MCP App CSP', () => {
  it('closes everything a resource does not declare', () => {
    const csp = appCsp({ connectDomains: [], resourceDomains: [] });
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("frame-src 'none'");
    expect(csp).toContain("default-src 'none'");
    expect(appCsp(undefined)).toBe(csp);
  });

  it('accepts declared origins and drops anything that could smuggle a directive', () => {
    const csp = appCsp({ connectDomains: ['https://api.example.test', "https://x.test; script-src 'unsafe-eval'", 'javascript:alert(1)', 42 as unknown as string] });
    expect(csp).toContain('connect-src https://api.example.test;');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toContain('javascript:');
  });

  it('puts the policy first in the document', () => {
    const html = withCsp('<!doctype html><html><head></head></html>', {});
    expect(html).toMatch(/^<meta http-equiv="Content-Security-Policy" content="default-src 'none'; /);
  });
});
