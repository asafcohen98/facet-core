// Acme Bank's React app. It embeds Halvard's elements with the generated React wrappers: no Halvard API
// calls, no tokens, no mapping code here; just a session endpoint on Acme's own backend.
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AlertFeed, Approvals, HostsTable } from '@facet/wrappers/generated/halvard/react';
import type { ElementEvent } from '@facet/wrappers';
import { NAMES, SESSION_URL, currentUser, fixedNow, requestedVersion } from '../user';

function App() {
  const as = currentUser(window.location.search);
  const now = fixedNow(window.location.search);
  const version = requestedVersion(window.location.search);
  const [events, setEvents] = useState<string[]>([]);
  const [refresh, setRefresh] = useState(0);
  const onEvent = (e: ElementEvent) => {
    setEvents((xs) => [...xs.slice(-3), e.type === 'action' ? `${e.operationId}: ${e.outcome}` : e.type === 'ready' && e.version !== undefined ? `ready: ${e.element} v${e.version}` : e.type]);
    // An action anywhere on the page refreshes the other elements.
    if (e.type === 'action') setRefresh((n) => n + 1);
  };
  const common = { sessionUrl: SESSION_URL, sessionBody: { as }, onEvent, refreshKey: refresh, ...(now === undefined ? {} : { now }), ...(version === undefined ? {} : { version }) };
  return (
    <>
      <header className="acme">
        <h1>Acme Bank · Security overview</h1>
        <span className="acme-user" data-testid="signed-in">Signed in as {NAMES[as]}<nav><a href={`/plain.html${window.location.search}`}>Plain HTML page</a></nav></span>
      </header>
      <main className="acme">
        <h2>Devices</h2>
        <p className="note">Halvard's device table, embedded with the generated React component.</p>
        <section data-testid="hosts" className="acme-slot">
          <HostsTable {...common} />
        </section>
        <h2>Alerts</h2>
        <section data-testid="alerts" className="acme-slot">
          <AlertFeed {...common} />
        </section>
        {as === 'soc-lead' ? (
          <>
            <h2>Approvals</h2>
            <section data-testid="approvals">
              <Approvals {...common} />
            </section>
          </>
        ) : null}
        <p className="acme-events" data-testid="element-events">{events.join(' · ')}</p>
      </main>
    </>
  );
}

const root = document.getElementById('root');
if (root === null) throw new Error('#root not found');
createRoot(root).render(<StrictMode><App /></StrictMode>);
