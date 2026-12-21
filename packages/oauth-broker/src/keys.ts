// The broker's signing key: an Ed25519 pair in PEM files (created on first start when allowed).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { exportJWK, importPKCS8, importSPKI } from 'jose';
import type { SigningKey } from './broker';

export async function brokerKeyFromFile(base: string, opts: { create: boolean }): Promise<SigningKey> {
  const priv = `${base}.pem`;
  const pub = `${base}.pub.pem`;
  if (!existsSync(priv)) {
    if (!opts.create) throw new Error(`the broker signing key ${priv} does not exist`);
    const k = generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    mkdirSync(dirname(priv), { recursive: true });
    writeFileSync(priv, k.privateKey, { mode: 0o600 });
    writeFileSync(pub, k.publicKey, { mode: 0o644 });
  }
  const privatePem = readFileSync(priv, 'utf8');
  const publicPem = readFileSync(pub, 'utf8');
  return brokerKeyFromPem(privatePem, publicPem);
}

export async function brokerKeyFromPem(privatePem: string, publicPem: string): Promise<SigningKey> {
  const privateKey = await importPKCS8(privatePem, 'EdDSA');
  const publicJwk = await exportJWK(await importSPKI(publicPem, 'EdDSA', { extractable: true }));
  const kid = createHash('sha256').update(publicPem).digest('base64url').slice(0, 16);
  return { privateKey, publicJwk, kid };
}

/** A fresh in-memory key (tests). */
export async function newBrokerKey(): Promise<SigningKey> {
  const k = generateKeyPairSync('ed25519', { privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  return brokerKeyFromPem(k.privateKey, k.publicKey);
}
