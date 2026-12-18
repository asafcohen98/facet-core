// A component contract: what a UI component accepts and emits, independent of how its source spells it.
// The mapper (packages/mapper) reads these, never the component source.

export type PropType =
  | { readonly kind: 'string'; readonly enum?: readonly string[] }
  | { readonly kind: 'number'; readonly enum?: readonly number[] }
  | { readonly kind: 'boolean' }
  | { readonly kind: 'array'; readonly items: PropType }
  | { readonly kind: 'object'; readonly name?: string; readonly props: readonly Prop[] }
  | { readonly kind: 'function'; readonly params: readonly Param[] }
  /** Anything Facet cannot bind data to (React nodes, class instances, unions of shapes). */
  | { readonly kind: 'unknown'; readonly raw: string };

export interface Param {
  readonly name: string;
  readonly type: PropType;
}

export interface Prop {
  readonly name: string;
  readonly type: PropType;
  readonly required: boolean;
  readonly description?: string;
  /** Default from the component source (destructuring default), as source text. */
  readonly default?: string;
}

/** A callback prop. Facet binds events to spec actions; it never runs a callback that is not bound. */
export interface EventContract {
  readonly name: string;
  readonly params: readonly Param[];
  readonly required: boolean;
  readonly description?: string;
}

export interface ComponentContract {
  readonly name: string;
  readonly description?: string;
  /** Data props (everything that is not a callback). */
  readonly props: readonly Prop[];
  readonly events: readonly EventContract[];
  /** Where each part of the contract came from. */
  readonly sources: readonly ContractSource[];
}

export type ContractSource = 'typescript' | 'storybook';

export interface ContractsFile {
  readonly version: 1;
  /** Package name of the component library. */
  readonly library: string;
  /** Version of the component library the contracts were extracted from. */
  readonly libraryVersion: string;
  readonly components: readonly ComponentContract[];
}
