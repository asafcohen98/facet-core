// The element app: what an MCP host renders for a Facet tool. It waits for the tool's result (the
// render decision and the filters the server accepted), then mounts the element core with the vendor's
// components, exactly as on the web, but with every gateway call going through the host to the MCP
// server.
import { App } from '@modelcontextprotocol/ext-apps';
import { mount, type ElementHandle } from '@facet/runtime/element';
import { KITS } from '@facet/wrappers/generated/halvard/kits';
import { filtersFrom, placeholderSession, readConfig, toolFetch } from './bridge';

const root = document.getElementById('root');
const say = (text: string) => {
  if (root === null) return;
  const p = document.createElement('p');
  p.className = 'facet-app-note';
  p.textContent = text;
  root.replaceChildren(p);
};

const cfg = readConfig(document);
const app = new App({ name: 'facet-element', version: '0.6.0' }, {}, { autoResize: true });
let handle: ElementHandle | undefined;

app.ontoolresult = (result) => {
  if (root === null || cfg === undefined) return;
  if (result.isError === true) return say(`${cfg.title} could not be shown.`);
  handle?.destroy();
  const host = document.createElement('div');
  root.replaceChildren(host);
  handle = mount(host, {
    element: cfg.element,
    session: placeholderSession,
    fetch: toolFetch(app),
    ...(KITS.bundle === undefined ? {} : { bundle: KITS.bundle }),
    ...(KITS.neutral === undefined ? {} : { neutral: KITS.neutral }),
    ...(cfg.component === undefined ? {} : { component: cfg.component }),
    ...(cfg.pin === undefined ? {} : { pin: cfg.pin }),
    filters: filtersFrom(cfg, result.structuredContent),
  });
};
app.onteardown = async () => {
  handle?.destroy();
  return {};
};

if (cfg === undefined) say('This element is misconfigured.');
else say(`Loading ${cfg.title}…`);
await app.connect();
