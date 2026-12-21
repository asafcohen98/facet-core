// Runs Acme's server. Everything comes from the environment:
//   ACME_PUBLIC_URL          this server's address (its sign-in issuer is ACME_PUBLIC_URL/idp)
//   CORDON_URL               the Cordon proxy the portal's panels talk to
//   CORDON_CONSOLE_URL       Cordon's console, allowed to sign admins in through Acme
//   ACME_DEMO_PASSWORD       the password of every demo person
//   ACME_IDP_PRIVATE_JWK     the sign-in signing key, as a JWK (JSON); without it a key is made at start
//   ACME_BILLING_KEY         a static key Cordon may present to the billing API (optional; ignored once
//                            ACME_CORDON_ISSUER is set, unless ACME_ALLOW_BILLING_KEY=1)
//   ACME_CORDON_ISSUER       Cordon's public URL: the billing API then accepts Cordon's short-lived signed
//                            token per call, checked against <issuer>/.well-known/jwks.json
//   ACME_BILLING_AUDIENCE    the name those tokens must carry (default acme-billing-api)
//   ACME_POLICY_SECRET       what Cordon signs its policy questions with
//   ACME_FLAGS_TOKEN         what Cordon presents when it asks for a flag
//   ACME_FLAGS_OFF           flags Acme has switched off, comma-separated
//   ACME_PORTAL_DIR          the built portal (default: dist/ next to this app)
//   ACME_BROKER_URL, ACME_BROKER_SECRET  Cordon's OAuth broker and its client secret at Acme's sign-in, for
//                            people who use Cordon from Claude or another MCP client
//   ACME_CORDON_CHANGES_SECRET  Cordon's change hook secret (its FACET_CHANGES_HOOK_SECRET): Acme tells Cordon
//                            when its staff switch a flag or a grant, and open screens follow
import { fileURLToPath } from 'node:url';
import { createRemoteJWKSet, type JWK } from 'jose';
import { buildAcme } from './server';

const need = (k: string) => {
  const v = process.env[k]?.trim();
  if (v === undefined || v === '') throw new Error(`${k} is required`);
  return v;
};
const port = Number(process.env.PORT ?? process.env.ACME_PORT ?? 4600);
const publicUrl = process.env.ACME_PUBLIC_URL ?? `http://localhost:${String(port)}`;
const jwk = process.env.ACME_IDP_PRIVATE_JWK;
const cordonIssuer = process.env.ACME_CORDON_ISSUER?.trim().replace(/\/$/, '') || undefined;
const keyText = process.env.ACME_BILLING_KEY?.trim();
const staticKey = keyText === undefined || keyText === '' || (cordonIssuer !== undefined && process.env.ACME_ALLOW_BILLING_KEY !== '1') ? undefined : keyText;
const app = await buildAcme({
  publicUrl,
  cordonUrl: process.env.CORDON_URL ?? 'http://localhost:4000',
  ...(process.env.CORDON_CONSOLE_URL === undefined ? {} : { cordonConsoleUrl: process.env.CORDON_CONSOLE_URL }),
  password: need('ACME_DEMO_PASSWORD'),
  ...(jwk === undefined || jwk === '' ? {} : { idpPrivateJwk: JSON.parse(jwk) as JWK }),
  // With Cordon's signed tokens on, the static key is refused unless ACME_ALLOW_BILLING_KEY=1 keeps it for a while.
  ...(staticKey === undefined ? {} : { billingKey: staticKey }),
  ...(cordonIssuer === undefined ? {} : {
    cordonAssertions: {
      keys: createRemoteJWKSet(new URL(`${cordonIssuer}/.well-known/jwks.json`), { cooldownDuration: 30_000, timeoutDuration: 3000 }),
      issuer: cordonIssuer, audience: process.env.ACME_BILLING_AUDIENCE ?? 'acme-billing-api',
    },
  }),
  policySecret: need('ACME_POLICY_SECRET'),
  flagsToken: need('ACME_FLAGS_TOKEN'),
  flagsOff: (process.env.ACME_FLAGS_OFF ?? '').split(',').map((f) => f.trim()).filter(Boolean),
  portalDir: process.env.ACME_PORTAL_DIR ?? fileURLToPath(new URL('../dist', import.meta.url)),
  ...(process.env.ACME_BROKER_URL?.trim() && process.env.ACME_BROKER_SECRET?.trim() ? { broker: { url: process.env.ACME_BROKER_URL.trim(), secret: process.env.ACME_BROKER_SECRET.trim() } } : {}),
  ...(process.env.ACME_CORDON_CHANGES_SECRET?.trim() ? { changesSecret: process.env.ACME_CORDON_CHANGES_SECRET.trim() } : {}),
  logger: true,
});
await app.listen({ host: process.env.ACME_HOST ?? '0.0.0.0', port });
