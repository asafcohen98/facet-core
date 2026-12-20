// The proxy's Ed25519 signing key: signs capability tokens (JWT) and approval decisions.
// Private key in a PEM file (0600), generated on first start in development; public key served as JWKS.
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { exportJWK, importPKCS8, importSPKI, type JWK } from 'jose';

export const SIGNING_ALG = 'Ed25519';

/** jose's key type (a Web Crypto CryptoKey). */
export type SigningKey = Awaited<ReturnType<typeof importPKCS8>>;

export interface SigningKeys {
  readonly kid: string;
  readonly privateKey: SigningKey;
  readonly publicKey: SigningKey;
  readonly jwks: { readonly keys: readonly JWK[] };
}

export function generatePem(): { privatePem: string; publicPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

export async function loadSigningKeys(privatePem: string, publicPem: string): Promise<SigningKeys> {
  const privateKey = await importPKCS8(privatePem, SIGNING_ALG);
  const publicKey = await importSPKI(publicPem, SIGNING_ALG, { extractable: true });
  const jwk = await exportJWK(publicKey);
  // kid: thumbprint-like, stable for the key.
  const kid = createHash('sha256').update(publicPem).digest('base64url').slice(0, 16);
  return { kid, privateKey, publicKey, jwks: { keys: [{ ...jwk, kid, alg: SIGNING_ALG, use: 'sig' }] } };
}

/** Reads `<base>.pem` and `<base>.pub.pem`, creating them (0600) when `create` is set. */
export async function signingKeysFromFile(base: string, opts: { create?: boolean } = {}): Promise<SigningKeys> {
  const priv = `${base}.pem`;
  const pub = `${base}.pub.pem`;
  if (!existsSync(priv)) {
    if (opts.create !== true) throw new Error(`signing key not found: ${priv}`);
    mkdirSync(dirname(priv), { recursive: true, mode: 0o700 });
    const { privatePem, publicPem } = generatePem();
    writeFileSync(priv, privatePem, { mode: 0o600, flag: 'wx' });
    writeFileSync(pub, publicPem, { mode: 0o644, flag: 'wx' });
  }
  return loadSigningKeys(readFileSync(priv, 'utf8'), readFileSync(pub, 'utf8'));
}
