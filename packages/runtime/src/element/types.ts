import type { ComponentType, ReactNode } from 'react';
import type { Action, Resource } from '@facet/spec-parser';
import type { ApprovalSummary, ElementDecision } from './client';

/** One release of the vendor's component library: its components by contract name, and its CSS. */
export interface LibraryRelease {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- props come from the mapping, checked against the contract at build time
  readonly components: Readonly<Record<string, ComponentType<any>>>;
  /** The library's CSS, scoped into the element's shadow root (see scopeCss). */
  readonly css: string;
}

/** The vendor's component library, by the release versions this bundle carries. */
export interface VendorBundle {
  readonly library: string;
  readonly releases: Readonly<Record<string, LibraryRelease>>;
}

export type AllowedDecision = Extract<ElementDecision, { decision: 'allow' | 'mask' }>;

export interface NeutralResourceProps {
  readonly resource: Resource;
  readonly body: unknown;
  readonly decision: AllowedDecision;
  readonly onAction: (action: Action, record?: Record<string, unknown>) => void;
  /** The shadow root host, for theme variables. */
  readonly host: HTMLElement;
}

export interface NeutralApprovalsProps {
  readonly approvals: readonly ApprovalSummary[];
  readonly onDecide: (id: string, verdict: 'approve' | 'reject') => void;
  readonly host: HTMLElement;
}

/** Facet's neutral kit, for elements the vendor has no component for (and for built-in elements). */
export interface NeutralKit {
  readonly css: string;
  readonly Resource: ComponentType<NeutralResourceProps>;
  readonly Approvals?: ComponentType<NeutralApprovalsProps>;
  readonly NotAvailable?: (props: { title: string; reason: string }) => ReactNode;
}

/** What the host page hears from an element. Never data: only outcomes. */
export type ElementEvent =
  | { readonly type: 'ready'; readonly element: string; readonly version?: string; readonly renderer: 'vendor' | 'neutral' }
  | { readonly type: 'not-available'; readonly element: string; readonly reason: string }
  | { readonly type: 'action'; readonly element: string; readonly operationId: string; readonly outcome: 'done' | 'failed' | 'pending-approval' | 'blocked' }
  | { readonly type: 'error'; readonly element: string; readonly message: string };
