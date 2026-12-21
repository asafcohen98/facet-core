// Acme Billing: the product Acme sells, as one of its customers' people see it every day (Northwind
// Traders or Globex). Acme built the page; the invoice and credit panels come from Cordon through
// @facet/embed, for whoever is signed in. The page holds no access rules: it sends the person's token, and
// Cordon decides what they see and may do.
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';
import { createCordonClient } from '@facet/embed';
import { CordonActivity, CordonApprovals, CordonWidget } from '@facet/embed/react';
import { Button, Switch } from '@facet/ui';
import { AcmeInvoices } from './AcmeInvoices';
import './app.css';

interface Config { issuer: string; clientId: string; cordonUrl: string; cordonConsoleUrl: string }

interface Customer { readonly id: string; readonly name: string; readonly plan: string; readonly ticket: string }
/** Each Acme Billing customer bills its own customers; these are the ones its people work on. */
const WORKSPACES: Readonly<Record<string, { readonly company: string; readonly customers: readonly Customer[] }>> = {
  northwind: {
    company: 'Northwind Traders',
    customers: [
      { id: 'LUMEN-114', name: 'Lumen Labs', plan: 'Annual plan, renegotiated in Q3', ticket: 'Asked for a refund on the annual plan (NW-1001) after a billing mistake.' },
      { id: 'BLUEPINE-07', name: 'Bluepine', plan: 'Monthly plan', ticket: 'Paid late twice; asked whether the late fee can be credited.' },
    ],
  },
  globex: {
    company: 'Globex',
    customers: [
      { id: 'LUMEN-114', name: 'Lumen Labs', plan: 'Pilot converted to paid', ticket: 'Asked for a credit on the first paid month (GX-2001).' },
      { id: 'QUARRY-3', name: 'Quarry & Co', plan: 'Starter plan', ticket: 'No open ticket.' },
    ],
  },
};

function SignedOut({ um }: { um: UserManager }) {
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <div className="grid w-full max-w-sm gap-5 rounded-xl border bg-white p-8 shadow-sm">
        <div className="flex items-center gap-2 font-semibold"><span className="bg-primary text-primary-foreground grid size-8 place-items-center rounded-md">A</span>Acme Billing</div>
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold">Invoices, refunds and credits</h1>
          <p className="text-muted-foreground text-sm">Billing for your company's customers. Sign in with your work account.</p>
        </div>
        <Button data-testid="acme-sign-in" onClick={() => void um.signinRedirect()}>Sign in</Button>
      </div>
    </main>
  );
}

function Desk({ cfg, user, um }: { cfg: Config; user: User; um: UserManager }) {
  const tid = typeof user.profile.tid === 'string' ? user.profile.tid : '';
  const ws = Object.hasOwn(WORKSPACES, tid) ? WORKSPACES[tid] : undefined;
  const customers = ws?.customers ?? [];
  const [customer, setCustomer] = useState<string | undefined>(customers[0]?.id);
  const [view, setView] = useState<'customer' | 'activity'>('customer');
  const c = customers.find((x) => x.id === customer) ?? customers[0];
  const token = user.access_token;
  const cordon = useMemo(() => createCordonClient({ url: cfg.cordonUrl, getToken: async () => token, surface: 'acme-desk' }), [cfg.cordonUrl, token]);
  // Whoever may read the company's own log (a finance manager, as Acme grants it) gets an Activity page.
  const [canReadLog, setCanReadLog] = useState(false);
  useEffect(() => { void cordon.activity?.({ limit: 1 }).then((r) => setCanReadLog(r.ok)).catch(() => setCanReadLog(false)); }, [cordon]);
  const roles = (user.profile.roles as string[] | undefined) ?? [];
  // Cordon's console is Acme's own tool. Customers' people approve and act here, in Acme Billing.
  const isAdmin = roles.includes('cordon_admin');
  return (
    <div className="min-h-screen">
      <header className="flex items-center justify-between border-b bg-white px-6 py-3">
        <div className="flex items-center gap-2 font-semibold"><span className="bg-primary text-primary-foreground grid size-7 place-items-center rounded-md text-sm">A</span>Acme Billing{ws !== undefined && <span className="text-muted-foreground font-normal" data-testid="acme-company">· {ws.company}</span>}</div>
        <div className="flex items-center gap-3 text-sm">
          {isAdmin && cfg.cordonConsoleUrl !== '' && <a className="text-muted-foreground underline-offset-4 hover:underline" href={cfg.cordonConsoleUrl} target="_blank" rel="noreferrer">Cordon console</a>}
          <span data-testid="acme-user"><span className="font-medium">{user.profile.name}</span> <span className="text-muted-foreground">{user.profile.email}</span></span>
          <Button variant="outline" size="sm" onClick={() => void um.signoutRedirect()}>Sign out</Button>
        </div>
      </header>
      <div className="mx-auto grid max-w-6xl gap-6 p-6 md:grid-cols-[220px_1fr]">
        <nav aria-label="Customers" className="grid content-start gap-1">
          <p className="text-muted-foreground px-2 pb-1 text-xs font-medium">Customers</p>
          {customers.map((x) => (
            <button key={x.id} onClick={() => { setCustomer(x.id); setView('customer'); }} aria-current={view === 'customer' && x.id === customer} className="rounded-md px-2 py-2 text-left text-sm aria-[current=true]:bg-white aria-[current=true]:shadow-sm">
              <span className="block font-medium">{x.name}</span><span className="text-muted-foreground text-xs">{x.id}</span>
            </button>
          ))}
          {canReadLog && ws !== undefined && (<>
            <p className="text-muted-foreground px-2 pt-4 pb-1 text-xs font-medium">{ws.company}</p>
            <button onClick={() => setView('activity')} aria-current={view === 'activity'} data-testid="acme-nav-activity" className="rounded-md px-2 py-2 text-left text-sm aria-[current=true]:bg-white aria-[current=true]:shadow-sm">
              <span className="block font-medium">Activity</span><span className="text-muted-foreground text-xs">Who saw and did what</span>
            </button>
          </>)}
        </nav>
        <main className="grid content-start gap-6">
          {c === undefined ? <AcmeSettings token={token} /> : view === 'activity' && ws !== undefined ? <CordonActivity client={cordon} title={`Activity at ${ws.company}`} /> : (<>
          <CordonApprovals client={cordon} me={user.profile.sub} />
          <section className="grid gap-1 rounded-xl border bg-white p-5">
            <h1 className="text-2xl font-semibold">{c.name}</h1>
            <p className="text-muted-foreground text-sm">{c.id} · {c.plan}</p>
            <p className="mt-2 text-sm"><span className="font-medium">Open ticket:</span> {c.ticket}</p>
          </section>
          <section data-testid="acme-invoices"><AcmeInvoices key={c.id} client={cordon} customer={c.id} /></section>
          <section data-testid="acme-credits"><CordonWidget client={cordon} widget="credits" params={{ customer: c.id }} live /></section>
          <p className="text-muted-foreground text-xs">Invoices is Acme's own table; credits is Cordon's ready-made panel. Both get their data and buttons through Cordon, for the person signed in, so Acme's page holds no access rules.</p>
          </>)}
        </main>
      </div>
    </div>
  );
}

interface Settings { customers: { id: string; name: string; flags: Record<string, boolean> }[]; supportRefunds: boolean; told?: boolean }
const FLAG_LABEL: Record<string, { name: string; what: string }> = {
  refunds_v2: { name: 'Refunds', what: 'The Refund button on invoices.' },
  credits_panel: { name: 'Credits panel', what: 'The credits panel and its Issue credit button.' },
};

/** Acme's own staff: the switches Acme already had (flags per customer, and what support may do). Cordon reads them live. */
function AcmeSettings({ token }: { token: string }) {
  const [s, setS] = useState<Settings>();
  const [note, setNote] = useState<string>();
  const call = async (path: string, body?: unknown) => {
    const r = await fetch(path, { method: body === undefined ? 'GET' : 'POST', headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!r.ok) { setNote(((await r.json().catch(() => ({}))) as { error?: string }).error ?? 'That did not work.'); return; }
    const next = (await r.json()) as Settings;
    setS(next);
    if (next.told !== undefined) setNote(next.told ? 'Saved. Open screens at that customer change now, through Cordon.' : 'Saved. Cordon was not told, so open screens change on their next load.');
  };
  useEffect(() => { void call('/acme-admin/settings'); }, [token]);
  return (
    <section className="grid gap-4" data-testid="acme-settings">
      <div className="grid gap-1 rounded-xl border bg-white p-5">
        <h1 className="text-xl font-semibold">Acme Billing settings for your customers</h1>
        <p className="text-muted-foreground text-sm">These are Acme's own flags and roles, in Acme's own systems. Cordon reads them on every screen, so a change shows up on screens that are already open, with nothing deployed.</p>
      </div>
      {note !== undefined && <p className="text-sm" role="status" data-testid="acme-settings-note">{note}</p>}
      {s?.customers.map((x) => (
        <div key={x.id} className="grid gap-3 rounded-xl border bg-white p-5" data-testid={`acme-settings-${x.id}`}>
          <h2 className="font-medium">{x.name}</h2>
          {Object.entries(x.flags).map(([k, v]) => (
            <label key={k} className="flex items-center justify-between gap-4 text-sm">
              <span><span className="font-medium">{FLAG_LABEL[k]?.name ?? k}</span><span className="text-muted-foreground block text-xs">{FLAG_LABEL[k]?.what ?? ''}</span></span>
              <Switch checked={v} onCheckedChange={(on) => void call('/acme-admin/flags', { tenant: x.id, flag: k, value: on })} data-testid={`acme-flag-${x.id}-${k}`} />
            </label>
          ))}
        </div>
      ))}
      {s !== undefined && (
        <div className="grid gap-3 rounded-xl border bg-white p-5">
          <h2 className="font-medium">Roles, for every customer</h2>
          <label className="flex items-center justify-between gap-4 text-sm">
            <span><span className="font-medium">Support may refund</span><span className="text-muted-foreground block text-xs">When off, only a finance manager sees the Refund button.</span></span>
            <Switch checked={s.supportRefunds} onCheckedChange={(on) => void call('/acme-admin/support-refunds', { value: on })} data-testid="acme-support-refunds" />
          </label>
        </div>
      )}
    </section>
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
