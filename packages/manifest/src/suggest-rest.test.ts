// From the fields a lifted REST page read off each answer (as the widget check notes them), the manifest gets
// those fields, with the generator's safe defaults; background reads become context; writes and reads of one
// record no widget maps are left to a person.
import { describe, expect, it } from 'vitest';
import { answerField, operationFor, sampleAnswer } from './check';
import { loadManifest } from './index';
import { suggestFromCalls } from './suggest';

const openapi = {
  openapi: '3.0.3',
  info: { title: 'Clinic', version: '1' },
  servers: [{ url: 'https://clinic.example/api' }],
  paths: {
    '/owners': { get: { operationId: 'listOwners', responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object', properties: { data: { type: 'array', items: { $ref: '#/components/schemas/Owner' } } } } } } } } } },
    '/owners/{id}': {
      get: { operationId: 'getOwner', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/Owner' } } } } } },
      delete: { operationId: 'deleteOwner', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 204: { description: 'gone' } } },
    },
    '/owners/{id}/notes': { get: { operationId: 'listNotes', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' } } } } } } } } } },
    '/settings': { get: { operationId: 'getSettings', responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object', properties: { clinicName: { type: 'string' }, hours: { type: 'object', properties: { opens: { type: 'string' } } }, apiKey: { type: 'string' } } } } } } } } },
  },
  components: {
    schemas: {
      Owner: { type: 'object', properties: { id: { type: 'integer' }, name: { type: 'string' }, email: { type: 'string', format: 'email' }, private_notes: { type: 'string' }, pets: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, born: { type: 'string', format: 'date' } } } } } },
    },
  },
};
const apiText = JSON.stringify(openapi);
const manifestText = `version: 1
widgets:
  owners:
    title: Owners
    kind: table
    source: { op: listOwners, items: data }
    lookup: { op: getOwner }
    withheld: [pets]
    requires: { permission: "owners:read" }
    fields:
      name: { label: Name }
`;

describe('manifest:suggest for a REST app', () => {
  it('adds the fields the page read, with safe defaults, and leaves the rest to a person', () => {
    const s = suggestFromCalls({
      manifestText,
      apiText,
      calls: [
        { method: 'GET', path: '/api/owners?q=', reads: ['data[].id', 'data[].name', 'data[].email', 'data[].pets[].name', 'data[].private_notes', 'data[].nope', 'then'] },
        { method: 'GET', path: '/api/owners/7', reads: ['pets[].born'] },
        { method: 'GET', path: '/api/settings', reads: ['clinicName', 'hours.opens', 'apiKey'] },
        { method: 'GET', path: '/api/owners/7/notes', reads: ['[].text'] },
        { method: 'DELETE', path: '/api/owners/7' },
        { method: 'GET', path: '/static/app.js' },
      ],
    });
    const m = loadManifest(s.yaml);
    const w = m.widgets.owners;
    expect(Object.keys(w?.fields ?? {}).sort()).toEqual(['email', 'name', 'pets[].born', 'pets[].name']);
    expect(w?.fields.email?.otherwise).toBe('mask');
    expect(w?.withheld).toEqual([]);
    expect(m.context.get_settings?.fields).toEqual(['clinicName', 'hours.opens']);
    expect(s.review.map((r) => r.message).join('\n')).toMatch(/private_notes, which looks private/);
    expect(s.review.map((r) => r.message).join('\n')).toMatch(/GET \/api\/owners\/7\/notes, which no widget maps/);
    expect(s.review.map((r) => r.message).join('\n')).toMatch(/DELETE \/api\/owners\/7, which no action maps/);
  });

  it('changes nothing when the manifest maps everything the page read', () => {
    const s = suggestFromCalls({ manifestText, apiText, calls: [{ method: 'GET', path: '/api/owners', reads: ['data[].name'] }] });
    expect(s.yaml).toBe(manifestText);
    expect(s.added).toEqual([]);
  });
});

describe('reading an operation by its answer', () => {
  it('finds the operation a call goes to, the field schema, and a made-up answer in its shape', () => {
    expect(operationFor(openapi, 'GET', '/api/owners/7/notes?x=1')).toEqual({ operationId: 'listNotes', pathParams: 1 });
    expect(operationFor(openapi, 'GET', '/api/owners')).toEqual({ operationId: 'listOwners', pathParams: 0 });
    expect(operationFor(openapi, 'PUT', '/api/owners')).toBeUndefined();
    expect(answerField(openapi, 'listOwners', 'data[].pets[].born')).toMatchObject({ format: 'date' });
    expect(answerField(openapi, 'listOwners', 'data[].missing')).toBeUndefined();
    const sample = sampleAnswer(openapi, 'listOwners') as { data: { id: number; email: string; pets: { born: string }[] }[] };
    expect(sample.data).toHaveLength(2);
    expect(sample.data.map((o) => o.id)).toEqual([1, 2]);
    expect(sample.data[0]).toMatchObject({ email: 'someone@example.com' });
    expect(sample.data[0]?.pets[0]?.born).toBe('2026-01-15');
  });
});
