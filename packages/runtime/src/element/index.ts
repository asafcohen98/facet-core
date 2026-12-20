/** The element core (M5): fetch via the gateway, bind with the published mapping, render, route actions. */
// First, before anything that defines a zod schema.
import './jitless';

export { mount, type MountOptions, type ElementHandle } from './mount';
export { ElementView, type ElementViewProps } from './ElementView';
export { ElementClient, ElementError, sessionFromEndpoint, cachedSession, asSession, itemParam, textInputs, type SessionInfo, type SessionSource, type ElementDecision, type PublishedMapping, type ActionOutcome, type ApprovalSummary, type FetchFn } from './client';
export { BASE_CSS, scopeCss } from './styles';
export type { VendorBundle, LibraryRelease, NeutralKit, NeutralResourceProps, NeutralApprovalsProps, ElementEvent, AllowedDecision } from './types';
