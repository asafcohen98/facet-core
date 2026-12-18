import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ComponentContract, ContractsFile } from '@facet/contracts';
import { parseSpec, type ApiModel, type Resource } from '@facet/spec-parser';

export const ROOT = resolve(import.meta.dirname, '../../..');

const specs = new Map<string, ApiModel>();
export function loadSpec(path: string): ApiModel {
  const full = resolve(ROOT, path);
  let m = specs.get(full);
  if (!m) {
    m = parseSpec(JSON.parse(readFileSync(full, 'utf8')));
    specs.set(full, m);
  }
  return m;
}

export function loadContracts(path: string): ContractsFile {
  return JSON.parse(readFileSync(resolve(ROOT, path), 'utf8')) as ContractsFile;
}

export function pick(model: ApiModel, contracts: ContractsFile, resource: string, component: string): { r: Resource; c: ComponentContract } {
  const r = model.resources.find((x) => x.id === resource);
  const c = contracts.components.find((x) => x.name === component);
  if (!r) throw new Error(`no resource ${resource} in ${model.title}`);
  if (!c) throw new Error(`no component ${component} in ${contracts.library}`);
  return { r, c };
}

/** True when the Anthropic SDK can find credentials (API key, auth token or an `ant auth login` profile). */
export function hasModelCredentials(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE);
}
