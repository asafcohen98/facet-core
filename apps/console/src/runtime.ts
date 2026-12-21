// Settings the console image serves at /cordon-config.json, written from the container's environment when
// it starts (see deploy/console/40-cordon-config.sh). Only addresses and public client ids: never a secret.
import { ssoConfigFromEnv, type SsoConfig } from './sso';

export interface RuntimeConfig {
  readonly proxyUrl?: string;
  readonly sso?: SsoConfig;
}

const httpUrl = (v: unknown): string | undefined => {
  if (typeof v !== 'string' || v === '') return undefined;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:' ? v.replace(/\/$/, '') : undefined;
  } catch {
    return undefined;
  }
};

/** Parses the served file. Anything malformed is ignored, so a bad file falls back to the build settings. */
export function parseRuntimeConfig(raw: unknown): RuntimeConfig {
  if (typeof raw !== 'object' || raw === null) return {};
  const r = raw as Record<string, unknown>;
  const proxyUrl = httpUrl(r.proxyUrl);
  const issuer = httpUrl(r.oidcIssuer);
  const sso = issuer === undefined ? undefined : ssoConfigFromEnv({
    VITE_CORDON_OIDC_ISSUER: issuer,
    VITE_CORDON_OIDC_CLIENT_ID: typeof r.oidcClientId === 'string' ? r.oidcClientId : undefined,
    VITE_CORDON_OIDC_SCOPE: typeof r.oidcScope === 'string' ? r.oidcScope : undefined,
    VITE_CORDON_OIDC_TOKEN: typeof r.oidcToken === 'string' ? r.oidcToken : undefined,
  });
  return { ...(proxyUrl === undefined ? {} : { proxyUrl }), ...(sso === undefined ? {} : { sso }) };
}

export async function runtimeConfig(fetchImpl: typeof fetch = fetch): Promise<RuntimeConfig> {
  try {
    const res = await fetchImpl('/cordon-config.json', { cache: 'no-store' });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return {};
    return parseRuntimeConfig(await res.json());
  } catch {
    return {};
  }
}
