import type { TenantEscapeCase } from '../registry';
import { demoVendorApiCases } from './demo-vendor-api';
import { gatewayCases } from './gateway';
import { mcpServerCases } from './mcp-server';

/** The suite. Every milestone that adds a route adds its cases here. */
export const cases: TenantEscapeCase[] = [...demoVendorApiCases, ...gatewayCases, ...mcpServerCases];
