/** Builds the Halvard OpenAPI 3.1 document from the operation table and schemas. */
import { operations, toOpenApiPath, type OperationDef } from './routes';
import { toComponentRefs, type JsonSchema } from './schemas';
import { RELEASES, schemasFor, type Release } from './release';

export const RATE_LIMIT_PER_MINUTE = 600;

const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

const rateLimitHeaders = {
  'X-RateLimit-Limit': { description: 'Requests allowed per window for this API key.', schema: { type: 'integer' } },
  'X-RateLimit-Remaining': { description: 'Requests left in the current window.', schema: { type: 'integer' } },
  'X-RateLimit-Reset': { description: 'Seconds until the window resets.', schema: { type: 'integer' } },
};

function operation(op: OperationDef): JsonSchema {
  const responses: Record<string, unknown> = {
    [op.ok.status]: {
      description: op.ok.description,
      headers: rateLimitHeaders,
      content: { 'application/json': { schema: toComponentRefs(op.ok.schema) } },
    },
    '400': { $ref: '#/components/responses/BadRequest' },
    '401': { $ref: '#/components/responses/Unauthorized' },
    '429': { $ref: '#/components/responses/RateLimited' },
  };
  if (op.errors.includes(404)) responses['404'] = { $ref: '#/components/responses/NotFound' };
  if (op.errors.includes(409)) responses['409'] = { $ref: '#/components/responses/Conflict' };

  return {
    operationId: op.operationId,
    tags: [op.tag],
    summary: op.summary,
    description: op.description,
    ...(op.params.length
      ? {
          parameters: op.params.map((p) => ({
            name: p.name,
            in: p.in,
            description: p.description,
            required: p.in === 'path' ? true : (p.required ?? false),
            schema: p.schema,
          })),
        }
      : {}),
    ...(op.body
      ? {
          requestBody: {
            required: false,
            description: op.body.description,
            content: { 'application/json': { schema: toComponentRefs(op.body.schema) } },
          },
        }
      : {}),
    responses,
  };
}

export function buildOpenApi(release: Release = 'current'): JsonSchema {
  const schemas = schemasFor(release);
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of operations) {
    const p = toOpenApiPath(op.path);
    (paths[p] ??= {})[op.method.toLowerCase()] = operation(op);
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Halvard Security API',
      version: RELEASES[release],
      summary: 'Endpoint detection and response for mid-size enterprises.',
      description:
        'Halvard Security is a fictional security vendor used to demonstrate Facet. ' +
        'Each API key belongs to one customer organisation and only sees that organisation\'s data. ' +
        `Requests are limited to ${RATE_LIMIT_PER_MINUTE} per minute per API key; exceeding it returns 429 with Retry-After.`,
      contact: { name: 'Halvard Security (fictional)', email: 'api@halvard.example' },
    },
    servers: [{ url: 'http://127.0.0.1:4200', description: 'Local demo' }],
    security: [{ bearerAuth: [] }],
    tags: [
      { name: 'Hosts', description: 'Computers and servers protected by the Halvard agent.' },
      { name: 'Alerts', description: 'Detections raised on hosts.' },
      { name: 'Vulnerabilities', description: 'Known vulnerabilities in installed software.' },
      { name: 'Users', description: 'People whose sign-ins Halvard monitors.' },
    ],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', description: 'Organisation API key.' },
      },
      schemas: Object.fromEntries(Object.entries(schemas).map(([k, v]) => [k, toComponentRefs(v)])),
      responses: {
        BadRequest: errorResponse('The request is malformed.'),
        Unauthorized: errorResponse('Missing or invalid API key.'),
        NotFound: errorResponse('No such resource in your organisation.'),
        Conflict: errorResponse('The resource is already in the requested state.'),
        RateLimited: {
          ...errorResponse('Too many requests for this API key.'),
          headers: { 'Retry-After': { description: 'Seconds to wait before retrying.', schema: { type: 'integer' } } },
        },
      },
    },
  };
}
