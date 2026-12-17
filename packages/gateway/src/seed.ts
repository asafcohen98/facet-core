// Development seed: the fictional vendor Halvard Security and its two customer tenants, with each
// tenant's Halvard API key stored envelope-encrypted. Public demo values only; never in production.
import { encryptSecret, type Kms } from './core/kms';
import { hashVendorKey } from './server';
import type { GatewayStore } from './stores/types';

export const DEMO = {
  vendor: { id: 'a1fa0000-0000-4000-8000-000000000001', name: 'Halvard Security (demo)' },
  vendorKey: 'fct_sk_demo_halvard_local_only',
  tenants: [
    { id: 'aceb0000-0000-4000-8000-000000000001', name: 'Acme Bank', dataResidency: 'eu-west', tier: 'enterprise', halvardKeyEnv: 'HALVARD_KEY_ACME', halvardKey: 'hv_demo_acme_bank_local_only' },
    { id: 'b0ea0000-0000-4000-8000-000000000002', name: 'Borealis Credit Union', dataResidency: 'eu-west', tier: 'standard', halvardKeyEnv: 'HALVARD_KEY_BOREALIS', halvardKey: 'hv_demo_borealis_local_only' },
  ],
} as const;

export async function seedDemo(store: GatewayStore, kms: Kms, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  await store.putVendor(DEMO.vendor, hashVendorKey(env.FACET_DEMO_VENDOR_KEY ?? DEMO.vendorKey));
  for (const t of DEMO.tenants) {
    await store.putTenant({ id: t.id, vendorId: DEMO.vendor.id, name: t.name, dataResidency: t.dataResidency, tier: t.tier });
    await store.putSecret(t.id, 'halvard', await encryptSecret(kms, t.id, 'halvard', env[t.halvardKeyEnv] ?? t.halvardKey));
  }
}
