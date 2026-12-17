import type { TenantEscapeCase } from '../registry';
import { demoVendorApiCases } from './demo-vendor-api';

/** The suite. Every milestone that adds a route adds its cases here. */
export const cases: TenantEscapeCase[] = [...demoVendorApiCases];
