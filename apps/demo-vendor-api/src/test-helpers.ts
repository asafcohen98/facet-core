/** Shared helpers for tests. Not imported by production code. */
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { inline, type SchemaName, schemas } from './schemas';

/** Compiles a named schema with JSON Schema 2020-12 (the dialect of OpenAPI 3.1). */
export function validator(name: SchemaName) {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  return ajv.compile(inline(schemas[name]) as object);
}

/** A fixed clock so seeds and timestamps are reproducible. */
export const FIXED_NOW = Date.parse('2026-12-17T09:00:00Z');
export const fixedClock = () => FIXED_NOW;

export const ACME = { authorization: 'Bearer hv_demo_acme_bank_local_only' };
export const BOREALIS = { authorization: 'Bearer hv_demo_borealis_local_only' };
