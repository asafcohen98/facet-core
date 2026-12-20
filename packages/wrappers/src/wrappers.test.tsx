import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { createApp, h, nextTick, ref } from 'vue';
import { ElementRef } from '@angular/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineAngularElement, defineGlobal, defineReactElement, defineVueElement, mountOptions, type ElementPreset } from './index';
import { fakeFetch, kits, until, type Call } from './test/fake';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const preset: ElementPreset = { element: 'halvard.hosts', component: 'Table', pin: '1.0.0', title: 'Hosts' };
const tick = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const shadowText = (root: ParentNode) => root.querySelector('[data-facet-element-name]')?.shadowRoot?.textContent ?? '';

let calls: Call[];
beforeEach(() => {
  calls = [];
  vi.stubGlobal('fetch', fakeFetch(calls));
  document.body.replaceChildren();
});
afterEach(() => vi.unstubAllGlobals());

describe('mountOptions', () => {
  it('pins to the generated version unless the embed overrides it', () => {
    expect(mountOptions(preset, kits, { sessionUrl: '/s' }).pin).toBe('1.0.0');
    expect(mountOptions(preset, kits, { sessionUrl: '/s', version: '1.1.0' }).pin).toBe('1.1.0');
    expect(mountOptions(preset, kits, { sessionUrl: '/s', version: 'current' }).pin).toBeUndefined();
    expect(mountOptions(preset, kits, { sessionUrl: '/s', sessionBody: { as: 'analyst' } }).session).toEqual({ url: '/s', body: { as: 'analyst' } });
  });
});

describe('React wrapper', () => {
  it('renders the element into a shadow root, pinned, and reloads on refreshKey', async () => {
    const HostsTable = defineReactElement('HostsTable', preset, kits);
    expect(HostsTable.displayName).toBe('HostsTable');
    const div = document.body.appendChild(document.createElement('div'));
    const root = createRoot(div);
    const events: string[] = [];
    act(() => root.render(createElement(HostsTable, { sessionUrl: '/api/session', sessionBody: { as: 'analyst' }, refreshKey: 1, onEvent: (e) => events.push(e.type) })));
    expect(await until(() => shadowText(div).includes('acme-ws-1'), tick)).toBe(true);
    // Nothing from the element lives in the page's own DOM.
    expect(div.querySelector('li')).toBeNull();
    expect(events).toContain('ready');
    expect(calls[0]?.body).toBe(JSON.stringify({ as: 'analyst' }));
    expect(calls.filter((c) => c.url.startsWith('http://gw.test')).every((c) => c.headers['facet-element-version'] === '1.0.0')).toBe(true);
    const before = calls.filter((c) => c.url.includes('/v1/upstreams/')).length;
    act(() => root.render(createElement(HostsTable, { sessionUrl: '/api/session', sessionBody: { as: 'analyst' }, refreshKey: 2 })));
    expect(await until(() => calls.filter((c) => c.url.includes('/v1/upstreams/')).length > before, tick)).toBe(true);
    act(() => root.unmount());
  });
});

describe('Vue wrapper', () => {
  it('mounts the same element core from a Vue app', async () => {
    const HostsTable = defineVueElement('HostsTable', preset, kits);
    const div = document.body.appendChild(document.createElement('div'));
    const seen: string[] = [];
    const key = ref(1);
    const app = createApp({ render: () => h(HostsTable, { sessionUrl: '/api/session', refreshKey: key.value, onEvent: (e: { type: string }) => seen.push(e.type) }) });
    app.mount(div);
    expect(await until(() => shadowText(div).includes('acme-ws-1'), tick)).toBe(true);
    expect(seen).toContain('ready');
    const before = calls.filter((c) => c.url.includes('/v1/upstreams/')).length;
    key.value = 2;
    await nextTick();
    expect(await until(() => calls.filter((c) => c.url.includes('/v1/upstreams/')).length > before, tick)).toBe(true);
    app.unmount();
    expect(div.querySelector('[data-facet-element-name]')).toBeNull();
  });
});

describe('Angular wrapper', () => {
  it('is a standalone component that mounts after view init and cleans up on destroy', async () => {
    const Cls = defineAngularElement('halvard-hosts-table', preset, kits);
    const meta = (Cls as unknown as { __annotations__?: { selector: string; standalone: boolean; template: string }[] }).__annotations__?.[0];
    expect(meta?.selector).toBe('halvard-hosts-table');
    expect(meta?.standalone).toBe(true);
    const host = document.body.appendChild(document.createElement('div'));
    const c = new Cls();
    c.sessionUrl = '/api/session';
    c.host = new ElementRef(host as HTMLDivElement);
    const seen: string[] = [];
    c.event.subscribe((e) => seen.push(e.type));
    c.ngAfterViewInit();
    expect(await until(() => (host.shadowRoot?.textContent ?? '').includes('acme-ws-1'), tick)).toBe(true);
    expect(seen).toContain('ready');
    act(() => c.ngOnDestroy());
    expect(host.hasAttribute('data-facet-mounted')).toBe(false);
  });
});

describe('mount.js global', () => {
  it('mounts by wrapper name or element name and refuses anything else', async () => {
    const api = defineGlobal({ HostsTable: preset }, kits);
    expect(api.elements).toEqual({ HostsTable: 'halvard.hosts' });
    const host = document.body.appendChild(document.createElement('div'));
    const h1 = api.mount(host, 'HostsTable', { sessionUrl: '/api/session' });
    expect(await until(() => (host.shadowRoot?.textContent ?? '').includes('acme-ws-1'), tick)).toBe(true);
    act(() => h1.destroy());
    expect(() => api.mount(host, 'Nope', { sessionUrl: '/api/session' })).toThrow(/Unknown element/);
    expect(() => api.mount(host, 'toString', { sessionUrl: '/api/session' })).toThrow(/Unknown element/);
    const h2 = api.mount(host, 'halvard.hosts', { sessionUrl: '/api/session' });
    act(() => h2.destroy());
  });
});
