// The resource model: what Facet understands about an API, independent of how the spec spells it.
// Every label and call in it is derived from the spec (principle 4); nothing comes from a model.

export type FieldKind =
  | 'text'
  | 'badge'
  | 'time'
  | 'date'
  | 'meter'
  | 'ip'
  | 'email'
  | 'url'
  | 'number'
  | 'boolean'
  | 'id'
  | 'list'
  | 'object';

export interface Field {
  /** Dot path inside the record, e.g. `risk_score` or `os.name`. */
  readonly path: string;
  /** Human label: the schema `title` if present, else the property name humanised. */
  readonly label: string;
  readonly kind: FieldKind;
  /** JSON Schema type (first non-null type). */
  readonly type: string;
  readonly format?: string;
  readonly enum?: readonly (string | number | boolean)[];
  readonly nullable: boolean;
  readonly required: boolean;
  readonly description?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  /** True when the schema marks the field secret-looking (writeOnly or `format: password`). */
  readonly sensitive: boolean;
}

export interface Param {
  readonly name: string;
  readonly in: 'path' | 'query' | 'header' | 'cookie';
  readonly required: boolean;
  readonly field: Field;
}

export type Pagination =
  | { readonly style: 'none' }
  | { readonly style: 'cursor'; readonly cursorParam: string; readonly limitParam?: string }
  | { readonly style: 'offset'; readonly offsetParam: string; readonly limitParam?: string }
  | { readonly style: 'page'; readonly pageParam: string; readonly sizeParam?: string };

export interface Operation {
  readonly operationId: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly summary?: string;
  readonly description?: string;
  readonly params: readonly Param[];
  readonly tags: readonly string[];
  readonly deprecated: boolean;
}

export interface ListOperation extends Operation {
  /** Where the array of records sits in the response body, e.g. [] (root), ['data'], ['data', 'affected_items']. */
  readonly itemsPath: readonly string[];
  readonly pagination: Pagination;
}

export type ActionPolicy = 'allow' | 'approval' | 'block';

export interface Action extends Operation {
  /** The verb, from the path (`isolate`) or from the method (`create`, `update`, `delete`). */
  readonly verb: string;
  /** Button text: the operation summary, else "<Verb> <resource>". */
  readonly label: string;
  /** `item`: needs a record id; `collection`: acts on the collection (create, bulk). */
  readonly scope: 'item' | 'collection';
  readonly destructive: boolean;
  /** Inferred default. Deny by default: destructive → approval, every other write → block. A human sets the real policy. */
  readonly policy: ActionPolicy;
  readonly policyReason: string;
  readonly body: readonly Field[];
  readonly bodyRequired: boolean;
}

export interface Resource {
  /** Stable id from the static path segments, e.g. `hosts`, `admin.realms.users`. */
  readonly id: string;
  /** Plural label from the last static segment: "Hosts". */
  readonly label: string;
  /** Singular label: "Host". */
  readonly singular: string;
  readonly kind: 'collection' | 'singleton';
  /** Collection path (no trailing id), e.g. `/hosts` or `/admin/realms/{realm}/users`. */
  readonly path: string;
  /** Path params that scope the collection (e.g. `realm`), not the record id. */
  readonly scopeParams: readonly string[];
  readonly list?: ListOperation;
  readonly detail?: Operation & { readonly idParam: string };
  readonly read?: Operation;
  /** Fields of one record (detail schema if present, else list item schema). */
  readonly fields: readonly Field[];
  /** Fields one list item carries (often fewer than the detail record). Absent without a list. */
  readonly listFields?: readonly Field[];
  /** The field that identifies a record (matches the detail id param), if found. */
  readonly idField?: string;
  readonly actions: readonly Action[];
  readonly description?: string;
}

export interface ApiModel {
  readonly title: string;
  readonly version: string;
  readonly openapi: string;
  readonly description?: string;
  readonly resources: readonly Resource[];
  readonly warnings: readonly string[];
  readonly stats: {
    readonly operations: number;
    readonly reads: number;
    readonly writes: number;
    readonly resources: number;
    readonly collections: number;
    readonly actions: number;
  };
}

export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';
export const HTTP_METHODS: readonly HttpMethod[] = ['get', 'post', 'put', 'patch', 'delete'];
