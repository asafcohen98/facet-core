import * as React from 'react';
import { ACCOUNTS, AUDIT, EXPOSURE, PEOPLE, type AuditEntry, type Exposure, type Level } from './data';

const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o)) as T;

export interface State {
  connected: boolean;
  connecting: number;
  live: Exposure;
  draft: Exposure;
  decided: Record<string, string>;
  choice: Record<string, string>;
  person: string;
  embedEl: string;
  audit: AuditEntry[];
  verified: boolean;
  published: number;
}
const initial = (): State => ({
  connected: true, connecting: -1, live: clone(EXPOSURE), draft: clone(EXPOSURE), decided: {},
  choice: { ack: 'Resolve alert', caption: 'OS', sync: 'Confirm and publish 1.1.0' },
  person: 'bea', embedEl: 'hosts', audit: clone(AUDIT), verified: false, published: 0,
});

interface Store { s: State; set: (f: (s: State) => State) => void; reset: () => void }
const Ctx = React.createContext<Store | null>(null);
export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [s, setS] = React.useState<State>(initial);
  const value = React.useMemo<Store>(() => ({ s, set: (f) => setS((x) => f(clone(x))), reset: () => setS(initial()) }), [s]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export function useStore(): Store {
  const v = React.useContext(Ctx);
  if (!v) throw new Error('StoreProvider missing');
  return v;
}

/** The level an account gets: its own override, else its plan's. */
export const accountLevel = (ex: Exposure, cap: string, account: string): Level => {
  const v = ex[cap]?.[account];
  const plan = ACCOUNTS.find((a) => a.id === account)?.plan ?? 'standard';
  return (v ?? ex[cap]?.[plan] ?? 0) as Level;
};
/** Effective level for a person: the strictest of account (or plan) and role. Deny wins. */
export const effective = (ex: Exposure, cap: string, personId: string): Level => {
  const p = PEOPLE.find((x) => x.id === personId) ?? PEOPLE[0];
  return Math.min(accountLevel(ex, cap, p.account), ex[cap]?.[p.role] ?? 0) as Level;
};
export const draftChanges = (s: State) => {
  const out: { cap: string; col: string; from: Level | null; to: Level | null }[] = [];
  for (const cap of Object.keys(s.draft)) for (const col of Object.keys(s.draft[cap])) {
    if (s.draft[cap][col] !== s.live[cap][col]) out.push({ cap, col, from: s.live[cap][col], to: s.draft[cap][col] });
  }
  return out;
};

export function useRoute(): [string, (r: string) => void] {
  const read = () => location.hash.slice(1) || 'overview';
  const [r, setR] = React.useState(read);
  React.useEffect(() => {
    const on = () => { setR(read()); window.scrollTo(0, 0); };
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return [r, (x) => { location.hash = x; }];
}
