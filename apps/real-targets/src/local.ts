// Local-only helpers for the seed, record and evidence scripts. Not used by Facet at runtime.
// Secrets are read from the running containers on demand and kept in memory only:
// never written to disk, never logged.
import { execFileSync, type ExecFileSyncOptions } from 'node:child_process';
import { request as httpsRequest } from 'node:https';
import { request as httpRequest } from 'node:http';
import { join } from 'node:path';

// The repo root compose file includes apps/real-targets/compose.yaml, so everything runs in one
// compose project ("facet").
const COMPOSE_FILE = join(import.meta.dirname, '..', '..', '..', 'docker-compose.yml');

export function compose(args: readonly string[], opts: ExecFileSyncOptions = {}): string {
  const out = execFileSync('docker', ['compose', '-f', COMPOSE_FILE, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    ...opts,
  });
  return typeof out === 'string' ? out : out.toString('utf8');
}

/** Reads a file inside a running service container (as root, since the secrets are root-only). */
export function readInContainer(service: string, path: string): string {
  return compose(['exec', '-T', '-u', '0', service, 'cat', path]);
}

export function envValue(envFile: string, key: string): string {
  const line = envFile.split('\n').find((l) => l.startsWith(`${key}=`));
  if (line === undefined) throw new Error(`${key} not found`);
  return line.slice(key.length + 1).trim();
}

export interface HttpResponse {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

export interface HttpRequest {
  readonly url: string;
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string | Buffer;
  /** PEM CA bundle to trust for this request only (the Wazuh API uses a local CA). */
  readonly ca?: string;
}

export function http(req: HttpRequest): Promise<HttpResponse> {
  const url = new URL(req.url);
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const r = send(
      url,
      {
        method: req.method ?? 'GET',
        headers: req.headers,
        ...(req.ca === undefined ? {} : { ca: req.ca }),
        timeout: 30_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
        });
        res.on('error', reject);
      },
    );
    r.on('timeout', () => r.destroy(new Error(`timeout: ${req.method ?? 'GET'} ${url.pathname}`)));
    r.on('error', reject);
    if (req.body !== undefined) r.write(req.body);
    r.end();
  });
}

export function json<T>(res: HttpResponse, what: string): T {
  if (res.status < 200 || res.status >= 300) {
    // Upstream error bodies carry no secrets; truncate to keep logs readable.
    throw new Error(`${what}: HTTP ${String(res.status)} ${res.body.slice(0, 300)}`);
  }
  return JSON.parse(res.body) as T;
}

// ---------------------------------------------------------------- Wazuh

export const WAZUH_URL = `https://127.0.0.1:${process.env['WAZUH_API_PORT'] ?? '55000'}`;
export const DOJO_URL = `http://127.0.0.1:${process.env['DD_PORT'] ?? '8080'}`;

export interface WazuhSession {
  readonly ca: string;
  readonly token: string;
  call(method: string, path: string, body?: unknown): Promise<HttpResponse>;
}

export async function wazuhLogin(): Promise<WazuhSession> {
  const ca = readInContainer('wazuh-manager', '/etc/wazuh-manager/ca/root-ca.pem');
  const password = envValue(readInContainer('wazuh-manager', '/bootstrap/manager.env'), 'WAZUH_MANAGER_API_PASSWORD');
  const res = await http({
    url: `${WAZUH_URL}/security/user/authenticate?raw=true`,
    method: 'POST',
    headers: { authorization: `Basic ${Buffer.from(`wazuh:${password}`).toString('base64')}` },
    ca,
  });
  if (res.status !== 200) throw new Error(`Wazuh login failed: HTTP ${String(res.status)}`);
  const token = res.body.trim();
  return {
    ca,
    token,
    call: (method, path, body) =>
      http({
        url: `${WAZUH_URL}${path}`,
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ca,
      }),
  };
}

// ---------------------------------------------------------------- DefectDojo

export interface DojoSession {
  readonly token: string;
  call(method: string, path: string, body?: unknown): Promise<HttpResponse>;
}

export async function dojoLogin(): Promise<DojoSession> {
  const password = readInContainer('dd-uwsgi', '/secrets/admin_password');
  const res = await http({
    url: `${DOJO_URL}/api/v2/api-token-auth/`,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password }),
  });
  const { token } = json<{ token: string }>(res, 'DefectDojo login');
  return {
    token,
    call: (method, path, body) =>
      http({
        url: `${DOJO_URL}${path}`,
        method,
        headers: {
          authorization: `Token ${token}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
  };
}
