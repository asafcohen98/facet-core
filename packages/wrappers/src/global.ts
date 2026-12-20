// The plain-HTML entry (`mount.js`): one global with a mount function per element, no framework needed.
//   <div id="hosts"></div>
//   <script type="module" src="https://elements.example/mount.js"></script>
//   <script type="module">FacetHalvard.mount(document.getElementById('hosts'), 'HostsTable', { sessionUrl: '/facet/session' })</script>
import { mount, type ElementHandle } from '@facet/runtime/element';
import { embedFrame, type FrameHandle } from './frame/parent';
import { mountOptions, type ElementPreset, type ElementProps, type Kits } from './preset';

export interface GlobalApi {
  /** Element names this script can mount, e.g. `{ HostsTable: 'halvard.hosts' }`. */
  readonly elements: Readonly<Record<string, string>>;
  mount(host: HTMLElement, name: string, props: ElementProps): ElementHandle;
  /** The same element in a sandboxed iframe on the elements origin (no element code runs in the page). */
  frame(container: HTMLElement, name: string, props: Omit<ElementProps, 'now'>): FrameHandle;
}

export function defineGlobal(presets: Readonly<Record<string, ElementPreset>>, kits: Kits, origin: { frameUrl?: string } = {}): GlobalApi {
  const find = (name: string): ElementPreset => {
    const preset = Object.hasOwn(presets, name) ? presets[name] : Object.values(presets).find((p) => p.element === name);
    if (preset === undefined) throw new Error(`Unknown element "${name}".`);
    return preset;
  };
  return {
    elements: Object.fromEntries(Object.entries(presets).map(([n, p]) => [n, p.element])),
    mount(host, name, props) {
      const preset = find(name);
      if (!(host instanceof HTMLElement)) throw new Error('mount() needs a host element.');
      if (typeof props.sessionUrl !== 'string') throw new Error('mount() needs a sessionUrl.');
      return mount(host, mountOptions(preset, kits, props));
    },
    frame(container, name, props) {
      const preset = find(name);
      if (origin.frameUrl === undefined) throw new Error('This script was built without a frame page.');
      const version = props.version ?? preset.pin;
      return embedFrame(container, {
        frameUrl: origin.frameUrl,
        element: preset.element,
        sessionUrl: props.sessionUrl,
        title: preset.title,
        ...(props.sessionBody === undefined ? {} : { sessionBody: props.sessionBody }),
        ...(version === undefined ? {} : { version }),
        ...(props.onEvent === undefined ? {} : { onEvent: props.onEvent }),
      });
    },
  };
}
