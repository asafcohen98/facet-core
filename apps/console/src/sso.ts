// Admin sign-in with the company's own IdP: OpenID Connect, authorization code with PKCE, no client
// secret in the browser. Set at build time:
//   VITE_CORDON_OIDC_ISSUER     the IdP's issuer URL (its /.well-known/openid-configuration is read)
//   VITE_CORDON_OIDC_CLIENT_ID  the public (SPA) client registered for the console
//   VITE_CORDON_OIDC_SCOPE      optional, default "openid profile email"; add the scope that makes the
//                               IdP issue an access token for the proxy's audience (e.g. api://cordon/admin)
//   VITE_CORDON_OIDC_TOKEN      optional: access_token (default) or id_token, whichever the proxy accepts
// Tokens live in sessionStorage, so closing the tab signs out.
import { UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';

export interface SsoConfig {
  readonly issuer: string;
  readonly clientId: string;
  readonly scope: string;
  readonly token: 'access_token' | 'id_token';
}

export function ssoConfigFromEnv(env: Record<string, string | undefined>): SsoConfig | undefined {
  const issuer = env.VITE_CORDON_OIDC_ISSUER?.trim();
  const clientId = env.VITE_CORDON_OIDC_CLIENT_ID?.trim();
  if (issuer === undefined || issuer === '' || clientId === undefined || clientId === '') return undefined;
  return {
    issuer,
    clientId,
    scope: env.VITE_CORDON_OIDC_SCOPE?.trim() || 'openid profile email',
    token: env.VITE_CORDON_OIDC_TOKEN === 'id_token' ? 'id_token' : 'access_token',
  };
}

export interface Sso {
  /** Finishes a sign-in redirect if the page is one, then returns the signed-in user, if any. */
  restore(): Promise<User | null>;
  signIn(): Promise<void>;
  signOut(): Promise<void>;
  tokenOf(u: User): string;
}

export function createSso(cfg: SsoConfig, origin = window.location.origin): Sso {
  const um = new UserManager({
    authority: cfg.issuer,
    client_id: cfg.clientId,
    redirect_uri: `${origin}/`,
    post_logout_redirect_uri: `${origin}/`,
    response_type: 'code',
    scope: cfg.scope,
    userStore: new WebStorageStateStore({ store: window.sessionStorage }),
    automaticSilentRenew: false,
  });
  return {
    async restore() {
      const q = new URLSearchParams(window.location.search);
      if (q.has('code') && q.has('state')) {
        const u = await um.signinRedirectCallback();
        window.history.replaceState(null, '', window.location.pathname);
        return u;
      }
      const u = await um.getUser();
      return u !== null && !u.expired ? u : null;
    },
    signIn: () => um.signinRedirect(),
    async signOut() {
      await um.removeUser();
      try {
        await um.signoutRedirect();
      } catch {
        // The IdP has no end-session endpoint: the local sign-out is enough.
        window.location.assign('/');
      }
    },
    tokenOf: (u) => (cfg.token === 'id_token' ? u.id_token ?? '' : u.access_token),
  };
}
