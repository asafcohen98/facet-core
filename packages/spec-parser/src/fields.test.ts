import { describe, expect, it } from 'vitest';
import { fieldKind, humanize, singularize } from './fields';
import type { Schema } from './schema';

const s = (over: Partial<Schema>): Schema => ({ nullable: false, required: [], readOnly: false, writeOnly: false, circular: false, ...over });

describe('humanize', () => {
  it.each([
    ['risk_score', 'Risk score'],
    ['lastKeepAlive', 'Last keep alive'],
    ['os.name', 'OS name'],
    ['registerIP', 'Register IP'],
    ['cvss_v3', 'CVSS v3'],
    ['revoke-sessions', 'Revoke sessions'],
    ['HTTPStatus', 'HTTP status'],
    ['id', 'ID'],
  ])('%s → %s', (input, out) => {
    expect(humanize(input)).toBe(out);
  });
});

describe('singularize', () => {
  it.each([
    ['Hosts', 'Host'],
    ['Vulnerabilities', 'Vulnerability'],
    ['Policies', 'Policy'],
    ['Addresses', 'Address'],
    ['Status', 'Status'],
    ['Analysis', 'Analysis'],
    ['Patches', 'Patch'],
    ['Enrollment tokens', 'Enrollment token'],
  ])('%s → %s', (input, out) => {
    expect(singularize(input)).toBe(out);
  });
});

describe('fieldKind', () => {
  it.each<[string, Partial<Schema>, string]>([
    ['status', { type: 'string', enum: ['a', 'b'] }, 'badge'],
    ['created_at', { type: 'string', format: 'date-time' }, 'time'],
    ['published', { type: 'string', format: 'date' }, 'date'],
    ['risk_score', { type: 'integer', minimum: 0, maximum: 100 }, 'meter'],
    ['count', { type: 'integer', minimum: 0 }, 'number'],
    ['addr', { type: 'string', format: 'ipv4' }, 'ip'],
    ['ip', { type: 'string' }, 'ip'],
    ['source_ip', { type: 'string' }, 'ip'],
    ['zip', { type: 'string' }, 'text'],
    ['owner', { type: 'string', format: 'email' }, 'email'],
    ['email', { type: 'string' }, 'email'],
    ['link', { type: 'string', format: 'uri' }, 'url'],
    ['enabled', { type: 'boolean' }, 'boolean'],
    ['agent_id', { type: 'string' }, 'id'],
    ['userId', { type: 'integer' }, 'id'],
    ['tags', { type: 'array', items: s({ type: 'string' }) }, 'list'],
    ['notes', { type: 'array', items: s({ type: 'object', properties: {} }) }, 'object'],
    ['meta', { type: 'object' }, 'object'],
    ['title', { type: 'string' }, 'text'],
  ])('%s %o → %s', (name, schema, kind) => {
    expect(fieldKind(name, s(schema))).toBe(kind);
  });
});
