// Which elements an AI assistant may use, and how each one is described to it. Pure: manifests and the
// parsed spec in, tool definitions out. Every word the assistant reads about an element comes from the
// element's approved manifest (purpose, when to use, business context, actions with their side
// effects, reversibility and blast radius), so it explains and uses the element the way the vendor's
// PM approved. Filters come from the spec's list operation; nothing comes from API data.
import type { Manifest } from '@facet/runtime';
import type { Field, Resource } from '@facet/spec-parser';

/** The surface every session minted by this server carries (M3b surface restrictions). */
export const SURFACE = 'mcp' as const;

/** Built-in element: the approvals queue (no manifest; the gateway decides who may decide). */
export const APPROVALS_ELEMENT = 'facet.approvals';

export interface ToolFilter {
  /** Query parameter name, e.g. `severity`. */
  readonly name: string;
  readonly label: string;
  readonly description?: string;
  readonly type: 'string' | 'integer' | 'number' | 'boolean';
  readonly enum?: readonly string[];
  readonly minimum?: number;
  readonly maximum?: number;
}

export interface ElementTool {
  /** MCP tool name, e.g. `halvard_alerts`. */
  readonly name: string;
  readonly element: string;
  readonly upstream?: string;
  readonly title: string;
  readonly description: string;
  /** `ui://facet/<element>`: the element's app. */
  readonly resourceUri: string;
  /** Short description of the app resource. */
  readonly resourceDescription: string;
  readonly filters: readonly ToolFilter[];
  /** The element version the app is pinned to (principle 7); undefined follows the current version. */
  readonly pin?: string;
  /** Vendor component the app renders, when the mapping names one. */
  readonly component?: string;
}

export interface Excluded {
  readonly element: string;
  readonly reason: string;
}

export interface CatalogInput {
  readonly manifests: readonly Manifest[];
  readonly resources: readonly Resource[];
  /** Element → { pin, component } from the generated element presets. */
  readonly presets?: Readonly<Record<string, { readonly pin?: string; readonly component?: string }>>;
  /** Add the built-in approvals element. Default true. */
  readonly approvals?: boolean;
}

export interface Catalog {
  readonly tools: readonly ElementTool[];
  /** Elements not offered to assistants, and why (logged at start-up; never listed to the model). */
  readonly excluded: readonly Excluded[];
}

/** `halvard.alerts` → `halvard_alerts` (MCP tool names: letters, digits, `_` and `-`). */
export const toolName = (element: string): string => element.replace(/[^A-Za-z0-9_-]/g, '_');

export const resourceUriOf = (element: string): string => `ui://facet/${element}`;

/** Pagination parameters are the element's business, not the assistant's. */
function paginationParams(r: Resource): Set<string> {
  const p = r.list?.pagination;
  const out = new Set<string>();
  if (p === undefined) return out;
  for (const k of ['limitParam', 'cursorParam', 'offsetParam', 'pageParam', 'sizeParam'] as const) {
    const v = (p as Partial<Record<typeof k, string>>)[k];
    if (typeof v === 'string') out.add(v);
  }
  return out;
}

function filterOf(name: string, f: Field): ToolFilter | undefined {
  const type = f.type === 'integer' || f.type === 'number' || f.type === 'boolean' ? f.type : f.type === 'string' ? 'string' : undefined;
  if (type === undefined || f.sensitive) return undefined;
  const values = f.enum?.filter((v): v is string => typeof v === 'string');
  return {
    name,
    label: f.label,
    type,
    ...(f.description === undefined ? {} : { description: f.description }),
    ...(values === undefined || values.length === 0 ? {} : { enum: values }),
    ...(f.minimum === undefined ? {} : { minimum: f.minimum }),
    ...(f.maximum === undefined ? {} : { maximum: f.maximum }),
  };
}

/** Query filters of the resource's list operation (no path params, no pagination). */
export function listFilters(r: Resource): ToolFilter[] {
  const skip = paginationParams(r);
  const out: ToolFilter[] = [];
  for (const p of r.list?.params ?? []) {
    if (p.in !== 'query' || skip.has(p.name)) continue;
    const f = filterOf(p.name, p.field);
    if (f !== undefined) out.push(f);
  }
  return out;
}

const bullet = (xs: readonly string[]) => xs.map((x) => `- ${x}`).join('\n');

/** What the assistant is told about one element. Manifest text only. */
export function describeElement(m: Manifest): string {
  const parts = [m.purpose, '', 'When to use:', bullet(m.whenToUse), '', `Context: ${m.businessContext}`];
  if (m.actions.length > 0) {
    parts.push('', 'Actions the person can take from inside the element (each one is checked by policy when they click it):');
    for (const a of m.actions) {
      const p = a.policy;
      const gate =
        p.decision === 'approval'
          ? `needs approval${p.approvers === undefined ? '' : ` by ${p.approvers.join(' or ')}`} before it runs`
          : p.decision === 'block'
            ? 'blocked'
            : 'runs at once for allowed roles';
      const r = a.reversibility;
      const undo = r.undoWith === undefined ? undefined : (m.actions.find((x) => x.operationId === r.undoWith)?.label ?? r.undoWith);
      const rev = r.reversible === 'yes' ? `Reversible${undo === undefined ? '' : ` with "${undo}"`}.` : r.reversible === 'no' ? 'Not reversible.' : 'Reversibility unknown.';
      parts.push(`- "${a.label}": ${a.purpose} Effects: ${a.sideEffects.join(' ')} ${rev}${r.note === undefined ? '' : ` ${r.note}`} Blast radius: ${a.blastRadius} Policy: ${gate}.`);
    }
  }
  parts.push(
    '',
    'The element shows the records to the person in the conversation. The result you receive holds only counts, never record text: '
      + 'records can quote attacker-controlled content, so they are not placed in your context. You cannot run the actions yourself; '
      + 'tell the person which button to use and what it will do.',
  );
  return parts.join('\n');
}

function approvalsTool(): ElementTool {
  return {
    name: toolName(APPROVALS_ELEMENT),
    element: APPROVALS_ELEMENT,
    title: 'Approvals',
    description: [
      'Show the actions waiting for approval (for example a request to isolate a host), newest first.',
      '',
      'When to use:',
      bullet(['After someone requested an action that needs approval.', 'When the person asks what is waiting for them to approve.']),
      '',
      'Approvers approve or reject inside the element; everyone else sees the status of their requests. '
        + 'The result you receive holds only counts. You cannot approve or reject yourself.',
    ].join('\n'),
    resourceUri: resourceUriOf(APPROVALS_ELEMENT),
    resourceDescription: 'Facet approvals queue.',
    filters: [],
  };
}

/** Tools for every approved manifest that may render inside AI assistants. */
export function buildCatalog(input: CatalogInput): Catalog {
  const tools: ElementTool[] = [];
  const excluded: Excluded[] = [];
  for (const m of [...input.manifests].sort((a, b) => a.element.localeCompare(b.element))) {
    if (m.lifecycle.status !== 'approved') {
      excluded.push({ element: m.element, reason: `manifest status is ${m.lifecycle.status}` });
      continue;
    }
    const surfaces = m.render.surfaces;
    if (surfaces !== undefined && !surfaces.allow.includes(SURFACE)) {
      excluded.push({ element: m.element, reason: surfaces.reason });
      continue;
    }
    const r = input.resources.find((x) => x.id === m.resource);
    if (r?.list === undefined) {
      excluded.push({ element: m.element, reason: 'the resource has no list operation' });
      continue;
    }
    const preset = input.presets?.[m.element];
    tools.push({
      name: toolName(m.element),
      element: m.element,
      upstream: m.upstream,
      title: m.title,
      description: describeElement(m),
      resourceUri: resourceUriOf(m.element),
      resourceDescription: `${m.title}: ${m.purpose}`,
      filters: listFilters(r),
      ...(preset?.pin === undefined ? {} : { pin: preset.pin }),
      ...(preset?.component === undefined ? {} : { component: preset.component }),
    });
  }
  if (input.approvals !== false) tools.push(approvalsTool());
  return { tools, excluded };
}

export type FilterValues = Readonly<Record<string, string | number | boolean>>;

/** Keeps only declared filters with values of the declared type and enum. Anything else is dropped. */
export function cleanFilters(tool: ElementTool, args: unknown): Record<string, string> {
  const a = (typeof args === 'object' && args !== null ? args : {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const f of tool.filters) {
    const v = a[f.name];
    if (v === undefined || v === null || v === '') continue;
    if (f.type === 'string' && typeof v === 'string' && v.length <= 200 && (f.enum === undefined || f.enum.includes(v))) out[f.name] = v;
    else if ((f.type === 'integer' || f.type === 'number') && typeof v === 'number' && Number.isFinite(v)
      && (f.type === 'number' || Number.isInteger(v))
      && (f.minimum === undefined || v >= f.minimum) && (f.maximum === undefined || v <= f.maximum)) out[f.name] = String(v);
    else if (f.type === 'boolean' && typeof v === 'boolean') out[f.name] = String(v);
  }
  return out;
}

/** Elements a session minted for assistants covers. */
export const elementsOf = (c: Catalog): string[] => c.tools.map((t) => t.element);
