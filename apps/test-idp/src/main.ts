// Runs the test IdP. TEST_IDP_REDIRECTS: the admin console's redirect URIs; TEST_IDP_BROKER_REDIRECT and
// TEST_IDP_BROKER_SECRET: Cordon's OAuth broker as a confidential client (for MCP sign-in).
import { createTestIdp, type TestIdpClient } from './idp';

const port = Number(process.env.TEST_IDP_PORT ?? 5190);
const issuer = process.env.TEST_IDP_ISSUER ?? `http://127.0.0.1:${String(port)}`;
const clients: TestIdpClient[] = [
  { clientId: process.env.TEST_IDP_CLIENT_ID ?? 'cordon-console', redirects: (process.env.TEST_IDP_REDIRECTS ?? 'http://127.0.0.1:5181/,http://localhost:5181/').split(',').map((s) => s.trim()) },
];
if (process.env.TEST_IDP_BROKER_REDIRECT !== undefined && process.env.TEST_IDP_BROKER_SECRET !== undefined) {
  clients.push({ clientId: 'cordon-broker', secret: process.env.TEST_IDP_BROKER_SECRET, redirects: [process.env.TEST_IDP_BROKER_REDIRECT] });
}
const server = await createTestIdp({ issuer, clients, ...(process.env.TEST_IDP_AUDIENCE === undefined ? {} : { audience: process.env.TEST_IDP_AUDIENCE }) });
server.listen(port, process.env.TEST_IDP_LISTEN ?? '127.0.0.1', () => process.stdout.write(`test IdP on ${issuer}\n`));
