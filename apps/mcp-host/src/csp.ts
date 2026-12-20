// The Content Security Policy the sandbox puts on an MCP App, built from the resource's declared
// `_meta.ui.csp` (MCP Apps spec): nothing is reachable unless the resource declares it, and only
// well-formed http(s) origins are accepted. Pure, shared by the sandbox page and its tests.
export interface ResourceCsp {
  readonly connectDomains?: readonly string[];
  readonly resourceDomains?: readonly string[];
  readonly frameDomains?: readonly string[];
  readonly baseUriDomains?: readonly string[];
}

const ORIGIN = /^https?:\/\/(?:\*\.)?[A-Za-z0-9.-]+(?::\d{1,5})?$/;

export const origins = (xs: readonly unknown[] | undefined): string[] =>
  (xs ?? []).filter((x): x is string => typeof x === 'string' && ORIGIN.test(x));

const or = (xs: string[], fallback: string) => (xs.length === 0 ? fallback : xs.join(' '));

export function appCsp(csp: ResourceCsp | undefined): string {
  const res = origins(csp?.resourceDomains);
  const extra = res.length === 0 ? '' : ` ${res.join(' ')}`;
  return [
    "default-src 'none'",
    // The app is one self-contained document: inline script and style are its own.
    `script-src 'unsafe-inline'${extra}`,
    `style-src 'unsafe-inline'${extra}`,
    `img-src data:${extra}`,
    `font-src data:${extra}`,
    `media-src data:${extra}`,
    `connect-src ${or(origins(csp?.connectDomains), "'none'")}`,
    `frame-src ${or(origins(csp?.frameDomains), "'none'")}`,
    `base-uri ${or(origins(csp?.baseUriDomains), "'none'")}`,
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ');
}

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** The app's HTML with its CSP as the first thing in the document, before any of the app's own markup. */
export function withCsp(html: string, csp: ResourceCsp | undefined): string {
  return `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(appCsp(csp))}">${html}`;
}
