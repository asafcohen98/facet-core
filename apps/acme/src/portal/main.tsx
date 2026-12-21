// Acme's billing desk: the app Acme's support and finance people use every day. Acme built the page; the
// invoice and credit panels come from Cordon through @facet/embed, for whoever is signed in. The page holds
// no access rules: it sends the person's Acme token, and Cordon decides what they see and may do.
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';
import { createCordonClient } from '@facet/embed';
import { CordonWidget } from '@facet/embed/react';
import { Button } from '@facet/ui';
import './app.css';

interface Config { issuer: string; clientId: string; cordonUrl: string; cordonConsoleUrl: string }

const CUSTOMERS = [
  { id: 'NORTHWIND-12', name: 'Northwind Traders', plan: 'Enterprise, three-year term', ticket: 'Asked for a refund on the onboarding package (ACM-3003) and a credit for last week\'s outage.' },
] as const;

function SignedOut({ um }: { um: UserManager }) {
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <div className="grid w-full max-w-sm gap-5 rounded-xl border bg-white p-8 shadow-sm">
        <div className="flex items-center gap-2 font-semibold"><span className="bg-primary text-primary-foreground grid size-8 place-items-center rounded-md">A</span>Acme Billing Desk</div>
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold">Customer billing, refunds and credits</h1>
          <p className="text-muted-foreground text-sm">For Acme's support and finance teams. Sign in with your Acme account.</p>
        </div>
        <Button data-testid="acme-sign-in" onClick={() => void um.signinRedirect()}>Sign in with Acme</Button>
      </div>
    </main>
  );
}

function Desk({ cfg, user, um }: { cfg: Config; user: User; um: UserManager }) {
  const [customer, setCustomer] = useState<string>(CUSTOMERS[0].id);
  const c = CUSTOMERS.find((x) => x.id === customer) ?? CUSTOMERS[0];
  const token = user.access_token;
  const cordon = useMemo(() => createCordonClient({ url: cfg.cordonUrl, getToken: async () => token, surface: 'acme-desk' }), [cfg.cordonUrl, token]);
  const roles = (user.profile.roles as string[] | undefined) ?? [];
  const isAdmin = roles.includes('cordon_admin') || roles.includes('finance_manager');
  return (
    <div className="min-h-screen">
      <header className="flex items-center justify-between border-b bg-white px-6 py-3">
        <div className="flex items-center gap-2 font-semibold"><span className="bg-primary text-primary-foreground grid size-7 place-items-center rounded-md text-sm">A</span>Acme Billing Desk</div>
        <div className="flex items-center gap-3 text-sm">
          {isAdmin && cfg.cordonConsoleUrl !== '' && <a className="text-muted-foreground underline-offset-4 hover:underline" href={cfg.cordonConsoleUrl} target="_blank" rel="noreferrer">Cordon console</a>}
          <span data-testid="acme-user"><span className="font-medium">{user.profile.name}</span> <span className="text-muted-foreground">{user.profile.email}</span></span>
          <Button variant="outline" size="sm" onClick={() => void um.signoutRedirect()}>Sign out</Button>
        </div>
      </header>
      <div className="mx-auto grid max-w-6xl gap-6 p-6 md:grid-cols-[220px_1fr]">
        <nav aria-label="Customers" className="grid content-start gap-1">
          <p className="text-muted-foreground px-2 pb-1 text-xs font-medium">Customers</p>
          {CUSTOMERS.map((x) => (
            <button key={x.id} onClick={() => setCustomer(x.id)} aria-current={x.id === customer} className="rounded-md px-2 py-2 text-left text-sm aria-[current=true]:bg-white aria-[current=true]:shadow-sm">
              <span className="block font-medium">{x.name}</span><span className="text-muted-foreground text-xs">{x.id}</span>
            </button>
          ))}
        </nav>
        <main className="grid content-start gap-6">
          <section className="grid gap-1 rounded-xl border bg-white p-5">
            <h1 className="text-2xl font-semibold">{c.name}</h1>
            <p className="text-muted-foreground text-sm">{c.id} · {c.plan}</p>
            <p className="mt-2 text-sm"><span className="font-medium">Open ticket:</span> {c.ticket}</p>
          </section>
          <section data-testid="acme-invoices"><CordonWidget client={cordon} widget="invoices" params={{ customer: c.id }} live /></section>
          <section data-testid="acme-credits"><CordonWidget client={cordon} widget="credits" params={{ customer: c.id }} live /></section>
          <p className="text-muted-foreground text-xs">Invoices and credits are shown through Cordon, for the person signed in. Acme's page holds no access rules.</p>
        </main>
      </div>
    </div>
  );
}

function App() {
  const [state, setState] = useState<{ cfg: Config; um: UserManager; user: User | null } | { error: string } | null>(null);
  useEffect(() => {
    void (async () => {
      try {
        const cfg = (await (await fetch('/acme-config.json', { cache: 'no-store' })).json()) as Config;
        const um = new UserManager({
          authority: cfg.issuer, client_id: cfg.clientId, redirect_uri: `${location.origin}/`, post_logout_redirect_uri: `${location.origin}/`,
          response_type: 'code', scope: 'openid profile email', userStore: new WebStorageStateStore({ store: sessionStorage }), automaticSilentRenew: false,
        });
        const q = new URLSearchParams(location.search);
        let user: User | null;
        if (q.has('code') && q.has('state')) {
          user = await um.signinRedirectCallback();
          history.replaceState(null, '', location.pathname);
        } else {
          user = await um.getUser();
          if (user?.expired === true) user = null;
        }
        setState({ cfg, um, user });
      } catch (e) {
        setState({ error: e instanceof Error ? e.message : 'Acme could not load.' });
      }
    })();
  }, []);
  if (state === null) return <p className="text-muted-foreground p-6 text-sm">Loading…</p>;
  if ('error' in state) return <p role="alert" className="p-6 text-sm">Sign-in did not finish: {state.error} <a className="underline" href="/">Try again</a></p>;
  return state.user === null ? <SignedOut um={state.um} /> : <Desk cfg={state.cfg} user={state.user} um={state.um} />;
}

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<StrictMode><App /></StrictMode>);
