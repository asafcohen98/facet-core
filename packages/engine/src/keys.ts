// The proxy's Ed25519 signing key: signs capability tokens (JWT) and approval decisions.
// Private key in a PEM file (0600), generated on first start in development; public keys served as JWKS.
// Rotation: every instance can also verify with extra public keys (the next key before the switch, the
// previous one after it), so instances that rotate at different moments still accept each other's
// capabilities and approvals. Tokens and signatures name their key by `kid`.
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { exportJWK, importPKCS8, importSPKI, type JWK } from 'jose';

export const SIGNING_ALG = 'Ed25519';

/** jose's key type (a Web Crypto CryptoKey). */
export type SigningKey = Awaited<ReturnType<typeof importPKCS8>>;

export interface SigningKeys {
  /** The key this instance signs with. */
  readonly kid: string;
  readonly privateKey: SigningKey;
  readonly publicKey: SigningKey;
  /** Every key this instance accepts, by kid: its own, plus the next or previous ones during a rotation. */
  readonly verifiers: ReadonlyMap<string, SigningKey>;
  readonly jwks: { readonly keys: readonly JWK[] };
}

const kidOf = (publicPem: string) => createHash('sha256').update(publicPem.trim()).digest('base64url').slice(0, 16);

export function generatePem(): { privatePem: string; publicPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

export async function loadSigningKeys(privatePem: string, publicPem: string, alsoAccept: readonly string[] = []): Promise<SigningKeys> {
  const privateKey = await importPKCS8(privatePem, SIGNING_ALG);
  const publicKey = await importSPKI(publicPem, SIGNING_ALG, { extractable: true });
  // kid: thumbprint-like, stable for the key.
  const kid = kidOf(publicPem);
  const verifiers = new Map<string, SigningKey>([[kid, publicKey]]);
  const jwks: JWK[] = [{ ...(await exportJWK(publicKey)), kid, alg: SIGNING_ALG, use: 'sig' }];
  for (const pem of alsoAccept) {
    const k = kidOf(pem);
    if (verifiers.has(k)) continue;
    const key = await importSPKI(pem, SIGNING_ALG, { extractable: true });
    verifiers.set(k, key);
    jwks.push({ ...(await exportJWK(key)), kid: k, alg: SIGNING_ALG, use: 'sig' });
  }
  return { kid, privateKey, publicKey, verifiers, jwks: { keys: jwks } };
}

/** Writes a new key pair as `<base>.pem` (0600) and `<base>.pub.pem`. Refuses to overwrite. */
export function writeNewKeyPair(base: string): { kid: string } {
  mkdirSync(dirname(base), { recursive: true, mode: 0o700 });
  const { privatePem, publicPem } = generatePem();
  writeFileSync(`${base}.pem`, privatePem, { mode: 0o600, flag: 'wx' });
  writeFileSync(`${base}.pub.pem`, publicPem, { mode: 0o644, flag: 'wx' });
  return { kid: kidOf(publicPem) };
}

/**
 * Reads `<base>.pem` and `<base>.pub.pem`, creating them (0600) when `create` is set. `alsoAccept` lists
 * public key files (`*.pub.pem`) this instance verifies with but does not sign with.
 */
export async function signingKeysFromFile(base: string, opts: { create?: boolean; alsoAccept?: readonly string[] } = {}): Promise<SigningKeys> {
  const priv = `${base}.pem`;
  const pub = `${base}.pub.pem`;
  if (!existsSync(priv)) {
    if (opts.create !== true) throw new Error(`signing key not found: ${priv}`);
    writeNewKeyPair(base);
  }
  return loadSigningKeys(readFileSync(priv, 'utf8'), readFileSync(pub, 'utf8'), (opts.alsoAccept ?? []).map((p) => readFileSync(p, 'utf8')));
}
