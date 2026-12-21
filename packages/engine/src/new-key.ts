// Writes a new Ed25519 signing key pair for a key rotation: `pnpm keys:new <base>` creates
// <base>.pem (0600) and <base>.pub.pem and prints the key id. Never overwrites a file.
import { writeNewKeyPair } from './keys';

const base = process.argv[2];
if (base === undefined || base === '') {
  process.stderr.write('usage: pnpm keys:new <path/without/extension>\n');
  process.exit(2);
}
try {
  const { kid } = writeNewKeyPair(base);
  process.stdout.write(`wrote ${base}.pem and ${base}.pub.pem (kid ${kid})\n`);
} catch (e) {
  process.stderr.write(`not written: ${e instanceof Error ? e.message : String(e)} (an existing key is never overwritten)\n`);
  process.exit(1);
}
