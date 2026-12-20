// stdio entry for desktop hosts (e.g. Claude Desktop). The host starts this process for one person;
// FACET_MCP_TOKEN names who (the same tokens as the HTTP endpoint). stdout carries the protocol only:
// diagnostics go to stderr.
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { configFromEnv } from './config';
import { createFacetMcpServer } from './mcp';

const cfg = configFromEnv();
const who = cfg.authenticate(process.env.FACET_MCP_TOKEN);
if (who === undefined) {
  process.stderr.write('facet-mcp: FACET_MCP_TOKEN does not name a known user (see docs/mcp.md)\n');
  process.exit(1);
}
process.stderr.write(`facet-mcp: serving ${String(cfg.deps.catalog.tools.length)} element tools over stdio\n`);
serveStdio(() => createFacetMcpServer(cfg.deps, who));
