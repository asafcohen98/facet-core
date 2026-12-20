// The postMessage protocol between a customer page and an element iframe on the elements origin.
// Both sides check the other's origin AND window on every message; anything else is ignored.
import type { ElementEvent, SessionInfo } from '@facet/runtime/element';

export type FrameToParent =
  | { readonly facet: 1; readonly type: 'session-request'; readonly id: number }
  | { readonly facet: 1; readonly type: 'event'; readonly event: ElementEvent }
  | { readonly facet: 1; readonly type: 'size'; readonly height: number };

export type ParentToFrame =
  | { readonly facet: 1; readonly type: 'session'; readonly id: number; readonly session: SessionInfo }
  | { readonly facet: 1; readonly type: 'session-error'; readonly id: number }
  | { readonly facet: 1; readonly type: 'reload' };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export function asFrameMessage(v: unknown): FrameToParent | undefined {
  if (!isObject(v) || v.facet !== 1) return undefined;
  if (v.type === 'session-request' && typeof v.id === 'number') return { facet: 1, type: 'session-request', id: v.id };
  if (v.type === 'size' && typeof v.height === 'number' && Number.isFinite(v.height)) return { facet: 1, type: 'size', height: v.height };
  if (v.type === 'event' && isObject(v.event) && typeof v.event.type === 'string') return { facet: 1, type: 'event', event: v.event as unknown as ElementEvent };
  return undefined;
}

export function asParentMessage(v: unknown): ParentToFrame | undefined {
  if (!isObject(v) || v.facet !== 1) return undefined;
  if (v.type === 'reload') return { facet: 1, type: 'reload' };
  if (v.type === 'session-error' && typeof v.id === 'number') return { facet: 1, type: 'session-error', id: v.id };
  if (v.type === 'session' && typeof v.id === 'number' && isObject(v.session)) {
    const s = v.session;
    if (typeof s.token === 'string' && typeof s.expiresAt === 'string' && typeof s.gateway === 'string') {
      return { facet: 1, type: 'session', id: v.id, session: { token: s.token, expiresAt: s.expiresAt, gateway: s.gateway } };
    }
  }
  return undefined;
}
