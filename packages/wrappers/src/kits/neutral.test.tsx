import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount } from '@facet/runtime/element';
import { tokenSets } from '@facet/tokens';
import { fakeFetch, until, type Call } from '../test/fake';
import { neutralKit } from './neutral';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const tick = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

let calls: Call[];
beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', fakeFetch(calls, { mapped: false }));
  // happy-dom has no matchMedia; Mantine asks for it.
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }));
  document.body.replaceChildren();
  document.head.replaceChildren();
  document.documentElement.removeAttribute('data-mantine-color-scheme');
});
afterEach(() => vi.unstubAllGlobals());

it('renders the neutral element with Mantine entirely inside the shadow root', async () => {
  const host = document.body.appendChild(document.createElement('div'));
  const kit = neutralKit(tokenSets.halvard);
  expect(kit.css).not.toMatch(/(^|[\s,}]):root\b/);
  const h = mount(host, { element: 'halvard.hosts', session: { url: '/api/session' }, neutral: kit, onEvent: () => undefined });
  const shadow = host.shadowRoot;
  expect(await until(() => (shadow?.textContent ?? '').includes('acme-ws-1'), tick)).toBe(true);
  // Theme variables and the colour scheme are set inside the element, never on the customer's page.
  expect(shadow?.querySelector('.facet-mantine')?.getAttribute('data-mantine-color-scheme')).toBe(tokenSets.halvard.colorScheme);
  expect(document.documentElement.hasAttribute('data-mantine-color-scheme')).toBe(false);
  expect(document.head.querySelectorAll('style').length).toBe(0);
  expect(shadow?.querySelector('[data-facet-element="resource"]')).not.toBeNull();
  act(() => h.destroy());
});
