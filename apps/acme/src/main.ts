// Runs Acme's server. Everything comes from the environment:
//   ACME_PUBLIC_URL          this server's address (its sign-in issuer is ACME_PUBLIC_URL/idp)
//   CORDON_URL               the Cordon proxy the portal's panels talk to
//   CORDON_CONSOLE_URL       Cordon's console, allowed to sign admins in through Acme
//   ACME_DEMO_PASSWORD       the password of every demo person
//   ACME_IDP_PRIVATE_JWK     the sign-in signing key, as a JWK (JSON); without it a key is made at start
//   ACME_BILLING_KEY         what Cordon presents to the billing API
//   ACME_POLICY_SECRET       what Cordon signs its policy questions with
//   ACME_FLAGS_TOKEN         what Cordon presents when it asks for a flag
//   ACME_FLAGS_OFF           flags Acme has switched off, comma-separated
//   ACME_PORTAL_DIR          the built portal (default: dist/ next to this app)
import { fileURLToPath } from 'node:url';
import type { JWK } from 'jose';
import { buildAcme } from './server';

const need = (k: string) => {
  const v = process.env[k]?.trim();
  if (v === undefined || v === '') throw new Error(`${k} is required`);
  return v;
};
const port = Number(process.env.PORT ?? process.env.ACME_PORT ?? 4600);
const publicUrl = process.env.ACME_PUBLIC_URL ?? `http://localhost:${String(port)}`;
const jwk = process.env.ACME_IDP_PRIVATE_JWK;
const app = await buildAcme({
  publicUrl,
  cordonUrl: process.env.CORDON_URL ?? 'http://localhost:4000',
  ...(process.env.CORDON_CONSOLE_URL === undefined ? {} : { cordonConsoleUrl: process.env.CORDON_CONSOLE_URL }),
  password: need('ACME_DEMO_PASSWORD'),
  ...(jwk === undefined || jwk === '' ? {} : { idpPrivateJwk: JSON.parse(jwk) as JWK }),
  billingKey: need('ACME_BILLING_KEY'),
  policySecret: need('ACME_POLICY_SECRET'),
  flagsToken: need('ACME_FLAGS_TOKEN'),
  flagsOff: (process.env.ACME_FLAGS_OFF ?? '').split(',').map((f) => f.trim()).filter(Boolean),
  portalDir: process.env.ACME_PORTAL_DIR ?? fileURLToPath(new URL('../dist', import.meta.url)),
  logger: true,
});
await app.listen({ host: process.env.ACME_HOST ?? '0.0.0.0', port });
