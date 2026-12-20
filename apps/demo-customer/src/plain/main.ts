// The plain HTML page's script: load mount.js from the elements origin, then mount by name. Everything
// here is what a customer would paste into a page with no framework.
import { NAMES, SESSION_URL, currentUser, fixedNow, requestedVersion } from '../user';

interface Handle { reload(): void }
interface FacetGlobal {
  mount(host: HTMLElement, name: string, props: Record<string, unknown>): Handle;
  frame(container: HTMLElement, name: string, props: Record<string, unknown>): Handle;
}

const as = currentUser(window.location.search);
const now = fixedNow(window.location.search);
const version = requestedVersion(window.location.search);
const byId = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (el === null) throw new Error(`#${id} missing`);
  return el;
};
const signedIn = document.querySelector('[data-testid="signed-in"]');
if (signedIn) signedIn.textContent = `Signed in as ${NAMES[as]}`;

function load(src: string): Promise<FacetGlobal> {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.type = 'module';
    s.src = src;
    s.crossOrigin = 'anonymous';
    s.onload = () => {
      const g = (window as { FacetHalvard?: FacetGlobal }).FacetHalvard;
      if (g) resolve(g);
      else reject(new Error('mount.js loaded without FacetHalvard'));
    };
    s.onerror = () => reject(new Error('mount.js failed to load'));
    document.head.appendChild(s);
  });
}

const log: string[] = [];
const handles: Handle[] = [];
const onEvent = (e: { type: string; element: string; operationId?: string; outcome?: string; version?: string }) => {
  log.push(e.type === 'action' ? `${e.operationId ?? ''}: ${e.outcome ?? ''}` : e.type === 'ready' && e.version !== undefined ? `ready: ${e.element} v${e.version}` : e.type);
  byId('element-events').textContent = log.slice(-6).join(' · ');
  if (e.type === 'action') for (const h of handles) h.reload();
};

const facet = await load(`${import.meta.env.VITE_FACET_ELEMENTS_URL}/mount.js`);
const props = { sessionUrl: SESSION_URL, sessionBody: { as }, onEvent, ...(now === undefined ? {} : { now }), ...(version === undefined ? {} : { version }) };
handles.push(facet.mount(byId('hosts'), 'HostsTable', props));
handles.push(facet.mount(byId('alerts'), 'AlertFeed', props));
if (as === 'soc-lead') {
  byId('approvals-title').hidden = false;
  handles.push(facet.mount(byId('approvals'), 'Approvals', props));
}
const { now: _now, ...frameProps } = props;
handles.push(facet.frame(byId('hosts-frame'), 'HostsTable', frameProps));
