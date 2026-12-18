import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ComponentContract, ContractsFile } from '@facet/contracts';
import { parseSpec, type ApiModel, type Resource } from '@facet/spec-parser';

const root = (p: string) => fileURLToPath(new URL(`../../../${p}`, import.meta.url));

export const halvardSpec = (): ApiModel => parseSpec(JSON.parse(readFileSync(root('specs/halvard.json'), 'utf8')));
export const wazuhSpec = (): ApiModel => parseSpec(JSON.parse(readFileSync(root('specs/wazuh-5.0.0.json'), 'utf8')));
export const halvardSpecText = (): string => readFileSync(root('specs/halvard.json'), 'utf8');
export const contracts = (): ContractsFile => JSON.parse(readFileSync(root('config/components/halvard/contracts.json'), 'utf8')) as ContractsFile;
export const labels = () => JSON.parse(readFileSync(fileURLToPath(new URL('../eval/labels.json', import.meta.url)), 'utf8'));

export function resource(model: ApiModel, id: string): Resource {
  const r = model.resources.find((x) => x.id === id);
  if (!r) throw new Error(`no resource ${id}`);
  return r;
}

export function component(name: string): ComponentContract {
  const c = contracts().components.find((x) => x.name === name);
  if (!c) throw new Error(`no component ${name}`);
  return c;
}
