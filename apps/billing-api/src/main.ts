import { createMockBilling } from '@facet/adapters';
import { buildBillingApi } from './server';

const port = Number(process.env.BILLING_PORT ?? 4200);
const serviceKey = process.env.BILLING_SERVICE_KEY ?? 'billing_service_key_local_only';
const app = buildBillingApi({ billing: createMockBilling(), serviceKey, logger: true });
await app.listen({ host: process.env.BILLING_HOST ?? '127.0.0.1', port });
