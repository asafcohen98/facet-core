// Envelope encryption for upstream credentials (CLAUDE.md: per-tenant envelope encryption behind a
// pluggable KMS). Each secret gets a fresh 256-bit data key; the data key is wrapped by the KMS;
// both ciphertexts are bound to the tenant id, so a row copied to another tenant will not decrypt.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface Kms {
  /** Identifies the master key, so rotation can find which key wrapped a data key. */
  readonly keyId: string;
  wrap(dataKey: Buffer, context: string): Promise<string>;
  unwrap(wrapped: string, context: string): Promise<Buffer>;
}

export interface EncryptedSecret {
  readonly v: 1;
  readonly kmsKeyId: string;
  readonly wrappedKey: string;
  readonly iv: string;
  readonly ciphertext: string;
  readonly tag: string;
}

const b64 = (b: Buffer): string => b.toString('base64');
const unb64 = (s: string): Buffer => Buffer.from(s, 'base64');

/** GCM tag and nonce sizes, pinned: a shorter tag must never be accepted. */
const TAG_BYTES = 16;
const IV_BYTES = 12;

function seal(key: Buffer, plaintext: Buffer, aad: string): { iv: string; ciphertext: string; tag: string } {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv: b64(iv), ciphertext: b64(ciphertext), tag: b64(cipher.getAuthTag()) };
}

function open(key: Buffer, sealed: { iv: string; ciphertext: string; tag: string }, aad: string): Buffer {
  const iv = unb64(sealed.iv);
  const tag = unb64(sealed.tag);
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error('sealed value has the wrong nonce or tag size');
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(unb64(sealed.ciphertext)), decipher.final()]);
}

const secretAad = (tenantId: string, name: string): string => `facet:secret:v1:${tenantId}:${name}`;
const keyAad = (tenantId: string): string => `facet:dek:v1:${tenantId}`;

export async function encryptSecret(kms: Kms, tenantId: string, name: string, plaintext: string): Promise<EncryptedSecret> {
  const dek = randomBytes(32);
  try {
    const sealed = seal(dek, Buffer.from(plaintext, 'utf8'), secretAad(tenantId, name));
    return { v: 1, kmsKeyId: kms.keyId, wrappedKey: await kms.wrap(dek, keyAad(tenantId)), ...sealed };
  } finally {
    dek.fill(0);
  }
}

export async function decryptSecret(kms: Kms, tenantId: string, name: string, secret: EncryptedSecret): Promise<string> {
  if (secret.v !== 1) throw new Error('unsupported secret version');
  if (secret.kmsKeyId !== kms.keyId) throw new Error('secret was wrapped by another KMS key');
  const dek = await kms.unwrap(secret.wrappedKey, keyAad(tenantId));
  try {
    return open(dek, secret, secretAad(tenantId, name)).toString('utf8');
  } finally {
    dek.fill(0);
  }
}

/**
 * POC KMS: a 256-bit master key in a local file (mode 0600). Vault and cloud KMS adapters implement
 * the same interface later. The key never leaves this process and is never logged.
 */
export class LocalFileKms implements Kms {
  readonly keyId: string;
  readonly #master: Buffer;

  private constructor(master: Buffer, keyId: string) {
    this.#master = master;
    this.keyId = keyId;
  }

  static fromKey(master: Buffer, keyId = 'local-1'): LocalFileKms {
    if (master.length !== 32) throw new Error('KMS master key must be 32 bytes');
    return new LocalFileKms(Buffer.from(master), keyId);
  }

  /** Loads the key file, or creates it (0600) when `create` is set and it does not exist. */
  static fromFile(path: string, opts: { create?: boolean; keyId?: string } = {}): LocalFileKms {
    if (!existsSync(path)) {
      if (opts.create !== true) throw new Error(`KMS key file not found: ${path}`);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, randomBytes(32).toString('base64'), { mode: 0o600, flag: 'wx' });
    }
    const mode = statSync(path).mode & 0o777;
    if ((mode & 0o077) !== 0) chmodSync(path, 0o600);
    return LocalFileKms.fromKey(Buffer.from(readFileSync(path, 'utf8').trim(), 'base64'), opts.keyId);
  }

  wrap(dataKey: Buffer, context: string): Promise<string> {
    return Promise.resolve(JSON.stringify(seal(this.#master, dataKey, context)));
  }

  unwrap(wrapped: string, context: string): Promise<Buffer> {
    const parsed = JSON.parse(wrapped) as { iv: string; ciphertext: string; tag: string };
    return Promise.resolve(open(this.#master, parsed, context));
  }
}
