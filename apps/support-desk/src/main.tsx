// A demo company's own support desk, a stand-in for the company's app. Everything on the page is the
// company's except the two panels, which come from Cordon through @facet/embed: the page holds no access rules.
import { StrictMode, useMemo } from 'react';
import { createRoot } from 'react-dom/client';
import { createCordonClient } from '@facet/embed';
import { CordonWidget } from '@facet/embed/react';
import './app.css';

const PROXY = import.meta.env.VITE_FACET_PROXY_URL ?? 'http://127.0.0.1:4000';
const CUSTOMER = 'LUMEN-114';
const COMPANY: Record<string, string> = { northwind: 'Northwind', globex: 'Globex' };

// The company's sign-in. In the demo the proxy's /demo/token stands in for the company's IdP.
const signIn = async (userId: string): Promise<string> => {
  const res = await fetch(new URL('/demo/token', PROXY), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId }) });
  return ((await res.json()) as { token: string }).token;
};

function Desk() {
  const person = new URLSearchParams(location.search).get('as') ?? 'sam@northwind';
  const company = COMPANY[person.split('@')[1] ?? ''] ?? 'Your company';
  const cordon = useMemo(() => createCordonClient({ url: PROXY, getToken: () => signIn(person), surface: 'support-desk' }), [person]);
  return (
    <div className="bg-background text-foreground min-h-screen">
      <header className="flex items-center justify-between border-b px-6 py-3">
        <div className="flex items-center gap-2 font-semibold"><span className="bg-primary text-primary-foreground grid size-7 place-items-center rounded-md text-sm">{company.slice(0, 1)}</span> {company} Support Desk</div>
        <div className="text-muted-foreground text-sm" data-testid="desk-user">Signed in as {person}</div>
      </header>
      <main className="mx-auto grid max-w-5xl gap-6 p-6">
        <section className="grid gap-1">
          <p className="text-muted-foreground text-xs uppercase tracking-wide">Customer</p>
          <h1 className="text-2xl font-semibold">Acme Corp <span className="text-muted-foreground text-base font-normal">({CUSTOMER})</span></h1>
          <p className="text-muted-foreground text-sm">Open ticket: "We were charged twice for November." Opened today.</p>
        </section>
        <section data-testid="desk-invoices">
          <CordonWidget client={cordon} widget="invoices" params={{ customer: CUSTOMER }} live />
        </section>
        <section data-testid="desk-credits">
          <CordonWidget client={cordon} widget="credits" params={{ customer: CUSTOMER }} live />
        </section>
        <p className="text-muted-foreground text-xs">The invoice and credit panels are rendered by Cordon for whoever is signed in. {company}'s page holds no access rules.</p>
      </main>
    </div>
  );
}

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<StrictMode><Desk /></StrictMode>);
