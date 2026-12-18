import type { ComponentContract, Prop, PropType } from './types';

/**
 * The subset of Storybook's `argTypes` Facet reads: a description and, for select-like controls,
 * the allowed options. Storybook is an optional second source: it can document a prop TypeScript
 * leaves bare and narrow a `string` to the values the designers allow. It never overrides a type
 * TypeScript already pins down, and never adds props or events that the component does not accept.
 */
export interface ArgType {
  readonly description?: string;
  readonly options?: readonly (string | number)[];
  readonly control?: string | { readonly type?: string };
}

export type ArgTypes = Readonly<Record<string, ArgType>>;

export function mergeArgTypes(contract: ComponentContract, argTypes: ArgTypes): ComponentContract {
  let used = false;
  const props = contract.props.map((p): Prop => {
    const a = argTypes[p.name];
    if (!a) return p;
    const description = p.description ?? (a.description?.trim() || undefined);
    const type = narrow(p.type, a.options);
    if (description === p.description && type === p.type) return p;
    used = true;
    return { ...p, type, ...(description ? { description } : {}) };
  });
  const events = contract.events.map((e) => {
    const description = e.description ?? (argTypes[e.name]?.description?.trim() || undefined);
    if (description === e.description) return e;
    used = true;
    return { ...e, ...(description ? { description } : {}) };
  });
  if (!used) return contract;
  return { ...contract, props, events, sources: [...new Set([...contract.sources, 'storybook' as const])] };
}

function narrow(type: PropType, options: readonly (string | number)[] | undefined): PropType {
  if (!options || options.length === 0) return type;
  if (type.kind === 'string' && !type.enum && options.every((o) => typeof o === 'string')) {
    return { kind: 'string', enum: options as readonly string[] };
  }
  if (type.kind === 'number' && !type.enum && options.every((o) => typeof o === 'number')) {
    return { kind: 'number', enum: options as readonly number[] };
  }
  return type;
}
