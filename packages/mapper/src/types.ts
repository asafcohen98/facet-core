// mapping.json: how one spec resource feeds one component. Read by the runtime (M5) as deterministic code:
// no model runs at request time (principle 1). Every binding records how sure Facet is and why.

export type Scalar = string | number | boolean;

export type Transform =
  /** Map each source enum value to a target value. Values not in the map render as "not available". */
  | { readonly kind: 'enum'; readonly map: Readonly<Record<string, Scalar>> }
  /** Normalise a date/time string. `iso8601` keeps a string; `epoch-ms` produces a number. */
  | { readonly kind: 'date'; readonly to: 'iso8601' | 'epoch-ms' }
  /** Bucket a number into an ordered label (lowest band first, `min` inclusive). */
  | { readonly kind: 'number-to-label'; readonly bands: readonly { readonly min: number; readonly label: string }[] }
  /** Render a number or boolean as text. */
  | { readonly kind: 'to-string' };

export type Stage = 'heuristic' | 'model' | 'human';

export interface Binding {
  /** Target prop. List mode: `rows[].name` (inside each item). Record mode: `name`. */
  readonly target: string;
  /** Source field path in the record; dots flatten nested objects (`os.name`). */
  readonly source: string;
  readonly transform?: Transform;
  /** 0–1. Below the review threshold, Studio asks a human to confirm (M7). */
  readonly confidence: number;
  readonly stage: Stage;
  /** Short, human-readable reasons the binding was chosen. Shown in Studio. */
  readonly reasons: readonly string[];
}

export interface EventBinding {
  /** Component callback prop, e.g. `onContain`. */
  readonly event: string;
  /** Spec operationId the event triggers, through the gateway, under its policy. */
  readonly action: string;
  /** Where the action's record id comes from: event param name → source field. */
  readonly args: readonly { readonly param: string; readonly source: string }[];
  readonly confidence: number;
  readonly stage: Stage;
  readonly reasons: readonly string[];
}

export interface ComponentMapping {
  readonly resource: string;
  readonly component: string;
  /** `list`: the resource's list feeds an array prop. `record`: one record feeds scalar props. */
  readonly mode: 'list' | 'record';
  /** The array prop in list mode (`rows`). */
  readonly dataProp?: string;
  readonly bindings: readonly Binding[];
  readonly events: readonly EventBinding[];
  readonly unbound: {
    /** Targets left empty. Required ones make the mapping incomplete. */
    readonly targets: readonly { readonly target: string; readonly required: boolean }[];
    readonly events: readonly string[];
  };
  /** Targets and events whose confidence is below the review threshold. */
  readonly review: readonly string[];
}

export interface MappingFile {
  readonly version: 1;
  readonly spec: { readonly title: string; readonly version: string };
  readonly library: { readonly name: string; readonly version: string };
  readonly mappings: readonly ComponentMapping[];
}

/** Bindings at or above this confidence need no human review. */
export const REVIEW_THRESHOLD = 0.6;
