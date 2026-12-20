// What a generated wrapper knows about one element at build time. Everything else (data, labels,
// policy, mapping) comes from the gateway at run time.
import type { ElementEvent, MountOptions, NeutralKit, VendorBundle } from '@facet/runtime/element';

export interface ElementPreset {
  /** Element name, e.g. `halvard.hosts`. */
  readonly element: string;
  /** The vendor component the element renders with, when the mapping has one (a resource can map to several). */
  readonly component?: string;
  /** Element version this wrapper was generated against. Embeds stay on it until they choose to move (principle 7). */
  readonly pin?: string;
  readonly title: string;
}

/** What the vendor's generated package carries: its component library releases and Facet's neutral kit. */
export interface Kits {
  readonly bundle?: VendorBundle;
  readonly neutral?: NeutralKit;
}

/** The props every framework wrapper takes. */
export interface ElementProps {
  /** The customer backend's endpoint that mints a Facet element session (POSTed from the page's own origin). */
  readonly sessionUrl: string;
  /** Sent in the session request body, e.g. which of the customer's users is signed in. */
  readonly sessionBody?: Record<string, unknown>;
  /** Override the generated pin; `'current'` follows the latest element version. */
  readonly version?: string;
  readonly onEvent?: (e: ElementEvent) => void;
  /** Fixed clock for relative times (screenshots and tests). */
  readonly now?: number;
}

export function mountOptions(preset: ElementPreset, kits: Kits, p: ElementProps): MountOptions {
  const pin = p.version === 'current' ? undefined : (p.version ?? preset.pin);
  return {
    element: preset.element,
    session: { url: p.sessionUrl, ...(p.sessionBody === undefined ? {} : { body: p.sessionBody }) },
    ...(kits.bundle === undefined ? {} : { bundle: kits.bundle }),
    ...(kits.neutral === undefined ? {} : { neutral: kits.neutral }),
    ...(preset.component === undefined ? {} : { component: preset.component }),
    ...(pin === undefined ? {} : { pin }),
    ...(p.onEvent === undefined ? {} : { onEvent: p.onEvent }),
    ...(p.now === undefined ? {} : { now: p.now }),
  };
}
