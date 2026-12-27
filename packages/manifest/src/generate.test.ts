import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { generateManifest, label, loadManifest, snake } from './index';

const read = (p: string) => parse(readFileSync(new URL(p, import.meta.url), 'utf8')) as unknown;
const billing = generateManifest(read('../../../apps/billing-api/openapi.yaml'));
const alerts = generateManifest(read('../fixtures/alerts.openapi.yaml'));

describe('manifest generator', () => {
  it('drafts a manifest that loads and passes the contract check, for both APIs', () => {
    expect(billing.check).toEqual([]);
    expect(alerts.check).toEqual([]);
    expect(Object.keys(loadManifest(billing.yaml).widgets)).toEqual(['invoices', 'credits']);
    expect(Object.keys(loadManifest(alerts.yaml).widgets)).toEqual(['alerts']);
  });

  it('finds lists, lookups, details, actions under a record, and the backend decision endpoint', () => {
    const m = loadManifest(billing.yaml);
    expect(m.widgets.invoices).toMatchObject({ kind: 'table', source: { op: 'listInvoices', params: ['customer'] }, lookup: { op: 'getInvoice' } });
    expect(m.widgets.credits).toMatchObject({ kind: 'detail', source: { op: 'getCredits', params: ['customer'] }, lookup: { op: 'getCreditAccount' } });
    expect(m.widgets.invoices?.actions.create_refund?.rules).toEqual([{ id: 'check-refund-velocity', delegate: { op: 'checkRefundVelocity' }, approvers: ['admin'] }]);
    expect(m.widgets.credits?.actions.issue_credit?.input.amount).toMatchObject({ type: 'number', max: 1000 });
    // A string with a short enum becomes a picker, a boolean a switch: no "people type it" review note.
    expect(m.widgets.credits?.actions.issue_credit?.input.kind).toEqual({ type: 'choice', label: 'Kind', required: false, options: ['goodwill', 'outage', 'billing_error'] });
    expect(m.widgets.credits?.actions.issue_credit?.input.notify_customer).toEqual({ type: 'boolean', label: 'Notify customer', required: false });
    expect(billing.review.map((r) => r.message).join(' ')).not.toMatch(/kind takes one of/);
  });

  it('starts safe: sensitive fields restricted, little reaches the model, every action gated and approved for agents', () => {
    const w = loadManifest(alerts.yaml).widgets.alerts!;
    expect(w.fields.assignee_email).toMatchObject({ show: { roles: ['admin'] }, otherwise: 'mask', toModel: false });
    expect(w.fields.source_ip).toMatchObject({ otherwise: 'hide' });
    expect(Object.entries(w.fields).filter(([, f]) => f.toModel).map(([k]) => k)).toEqual(['title', 'severity', 'status']);
    // An untyped object stays inside Cordon; a list of plain values is a field of its own, one value per item.
    expect(w.withheld).toEqual(['raw_event']);
    expect(w.fields['tags[]']).toMatchObject({ label: 'Tags' });
    expect(w.actions.resolve_alert).toMatchObject({ requires: { permission: 'alerts:resolve_alert' }, agents: 'approval', approvers: ['admin'] });
    expect(w.actions.delete).toMatchObject({ default: 'approval', agents: 'never' });
  });

  it('says what it left out and what a person must decide', () => {
    expect(alerts.skipped.map((s) => s.path)).toEqual(['suppressAlert', 'health']);
    expect(loadManifest(alerts.yaml).widgets.alerts?.source.params).toEqual(['severity', 'status']);
    expect(billing.review.some((r) => r.message.includes('record.refundable'))).toBe(true);
    expect(billing.yaml.startsWith('# Draft manifest')).toBe(true);
  });

  it('names things the way the manifest wants them', () => {
    expect(snake('createRefund')).toBe('create_refund');
    expect(snake('alert-id')).toBe('alert_id');
    expect(label('source_ip')).toBe('Source IP');
  });

  it('refuses a file that is not OpenAPI', () => {
    expect(() => generateManifest({ hello: 'world' })).toThrow(/not an OpenAPI/);
  });
});

describe('real-world API shapes', () => {
  // The shapes that public APIs (GitHub, Stripe, Jira, Asana, DigitalOcean, Zoom) use and the first draft got wrong.
  const spec = {
    openapi: '3.0.3',
    paths: {
      '/v1/projects': {
        get: { operationId: 'projects/list', parameters: [{ $ref: '#/components/parameters/workspace' }, { name: 'limit', in: 'query' }, { name: 'offset', in: 'query' }],
          responses: { 200: { $ref: '#/components/responses/ProjectList' } } },
      },
      '/v1/projects/{projectGid}': {
        parameters: [{ name: 'projectGid', in: 'path', required: true }],
        get: { operationId: 'GET_projects-project_gid', responses: { 200: { content: { 'application/json; charset=utf-8': { schema: { type: 'object', properties: { data: { $ref: '#/components/schemas/Project' } } } } } } } },
        delete: { operationId: 'DeleteProjectsProject', responses: { 204: { description: 'gone' } } },
      },
      '/v1/projects/{projectGid}/archive': {
        post: { operationId: 'PostProjectsProjectArchive', parameters: [{ name: 'projectGid', in: 'path', required: true }],
          requestBody: { $ref: '#/components/requestBodies/Archive' }, responses: { 200: { description: 'ok' } } },
      },
    },
    components: {
      parameters: { workspace: { name: 'workspace', in: 'query', required: true, schema: { type: 'string' } } },
      requestBodies: { Archive: { content: { 'application/json': { schema: { type: 'object', properties: { reason: { type: 'string', maxLength: 1_000_000 } } } } } } },
      responses: { ProjectList: { description: 'ok', content: { 'application/json': { schema: { allOf: [{ type: 'object', properties: { data: { type: 'array', items: { $ref: '#/components/schemas/Project' } } } }, { $ref: '#/components/schemas/Page' }] } } } } },
      schemas: {
        Page: { type: 'object', properties: { next_page: { type: 'string' } } },
        Resource: { type: 'object', properties: { gid: { type: 'string' }, resourceType: { type: 'string' } } },
        Project: { allOf: [{ $ref: '#/components/schemas/Resource' }, { type: 'object', properties: { name: { type: 'string' }, ownerEmail: { type: 'string' }, createdAt: { type: 'string', format: 'date-time' }, settings: { type: 'object' } } }] },
      },
    },
  };
  const g = generateManifest(spec);
  const w = loadManifest(g.yaml).widgets.projects!;

  it('reads wrapped lists and records, merged allOf, camelCase fields and referenced parameters and bodies', () => {
    expect(g.check).toEqual([]);
    expect(w.source).toEqual({ op: 'projects/list', params: ['workspace'], items: 'data' });
    expect(w.lookup).toEqual({ op: 'GET_projects-project_gid', record: 'data' });
    expect(w.recordId).toBe('gid');
    expect(Object.keys(w.fields)).toEqual(['resourceType', 'name', 'ownerEmail', 'createdAt']);
    expect(w.fields.ownerEmail).toMatchObject({ otherwise: 'mask' });
    expect(w.fields.createdAt?.format).toBe('date');
    expect(w.withheld).toEqual(['settings']);
  });

  it('names generated actions by what they do, and keeps limits in range', () => {
    expect(Object.keys(w.actions)).toEqual(['delete', 'archive']);
    expect(w.actions.archive?.input.reason?.maxLength).toBe(10_000);
  });

  it('drafts only the part of a big API that is asked for', () => {
    expect(Object.keys(loadManifest(generateManifest(read('../fixtures/alerts.openapi.yaml'), { only: ['nothing-here'] }).yaml).widgets)).toEqual([]);
  });
});

describe('records that live under another', () => {
  // Issues under a repository, addressed as Gitea and GitHub do: /repos/{owner}/{repo}/issues/{index}.
  const issue = { type: 'object', properties: { id: { type: 'integer' }, number: { type: 'integer' }, title: { type: 'string' }, state: { type: 'string', enum: ['open', 'closed'] } } };
  const path = (p: string) => ({ name: p, in: 'path', required: true, schema: { type: 'string' } });
  const spec = {
    openapi: '3.0.3', info: { title: 'Issues', version: '1' },
    paths: {
      '/repos/{owner}/{repo}/issues': { get: { operationId: 'listIssues', parameters: [path('owner'), path('repo')], responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'array', items: issue } } } } } } },
      '/repos/{owner}/{repo}/issues/{index}': {
        get: { operationId: 'getIssue', parameters: [path('owner'), path('repo'), path('index')], responses: { 200: { description: 'ok', content: { 'application/json': { schema: issue } } } } },
        patch: { operationId: 'editIssue', parameters: [path('owner'), path('repo'), path('index')], requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { title: { type: 'string' }, state: { type: 'string', enum: ['open', 'closed'] } } } } } }, responses: { 201: { description: 'ok' } } },
      },
    },
  };

  it('pairs the list with its lookup, addresses records by their number, and drafts their actions', () => {
    const g = generateManifest(spec);
    expect(g.check).toEqual([]);
    const w = loadManifest(g.yaml).widgets.issues!;
    expect(w.source).toMatchObject({ op: 'listIssues', params: ['owner', 'repo'] });
    expect(w.lookup?.op).toBe('getIssue');
    expect(w.recordId).toBe('number');
    expect(Object.keys(w.actions)).toEqual(['edit_issue']);
  });
});

describe('descriptions written like Medusa\'s', () => {
  // A list as `allOf` paging fields and an untyped array, one record in a `{ product: ... }` envelope, and an
  // update body made of `allOf` parts.
  const product = { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, subtitle: { type: 'string', nullable: true } } };
  const spec = {
    openapi: '3.0.0', info: { title: 'Shop', version: '1' },
    components: { schemas: { Product: product, ProductResponse: { type: 'object', required: ['product'], properties: { product: { $ref: '#/components/schemas/Product' } } }, UpdateProduct: { type: 'object', properties: { title: { type: 'string' } } } } },
    paths: {
      '/admin/products': { get: { operationId: 'GetProducts', responses: { 200: { description: 'ok', content: { 'application/json': { schema: { allOf: [
        { type: 'object', properties: { limit: { type: 'number' }, offset: { type: 'number' }, count: { type: 'number' } } },
        { type: 'object', properties: { products: { type: 'array', items: { type: 'object' } } } },
      ] } } } } } } },
      '/admin/products/{id}': {
        get: { operationId: 'GetProductsId', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { 200: { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/ProductResponse' } } } } } },
        post: { operationId: 'PostProductsId', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], requestBody: { content: { 'application/json': { schema: { allOf: [{ $ref: '#/components/schemas/UpdateProduct' }, { type: 'object', properties: { subtitle: { type: 'string' } } }] } } } }, responses: { 200: { description: 'ok' } } },
      },
    },
  };

  it('finds the list, its records\' type from the lookup, the envelope and every body key', () => {
    const g = generateManifest(spec);
    expect(g.check).toEqual([]);
    const w = loadManifest(g.yaml).widgets.products!;
    expect(w.source).toMatchObject({ op: 'GetProducts', items: 'products' });
    expect(w.lookup).toEqual({ op: 'GetProductsId', record: 'product' });
    expect(Object.keys(w.fields).sort()).toEqual(['subtitle', 'title']);
    expect(Object.keys(w.actions.update?.input ?? {}).sort()).toEqual(['subtitle', 'title']);
  });
});

describe('a record that holds one list', () => {
  it('is a record (an owner with its pets), not an envelope around the pets', () => {
    const pet = { type: 'object', properties: { id: { type: 'integer' }, name: { type: 'string' } } };
    const owner = { type: 'object', properties: { id: { type: 'integer' }, lastName: { type: 'string' }, pets: { type: 'array', items: pet } } };
    const p = (n: string) => ({ name: n, in: 'path', required: true, schema: { type: 'integer' } });
    const spec = { openapi: '3.0.0', info: { title: 'Clinic', version: '1' }, components: { schemas: { Owner: owner } }, paths: {
      '/owners': { get: { operationId: 'listOwners', responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Owner' } } } } } } } },
      '/owners/{ownerId}': {
        get: { operationId: 'getOwner', parameters: [p('ownerId')], responses: { 200: { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/Owner' } } } } } },
        put: { operationId: 'updateOwner', parameters: [p('ownerId')], requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { lastName: { type: 'string' } } } } } }, responses: { 204: { description: 'ok' } } },
      },
    } };
    const w = loadManifest(generateManifest(spec).yaml).widgets.owners!;
    expect(w.lookup?.op).toBe('getOwner');
    expect(Object.keys(w.actions)).toEqual(['update_owner']);
  });
});
