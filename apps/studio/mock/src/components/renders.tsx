// What customers see: Halvard's own components (Carbon look) and Facet's neutral elements (for DefectDojo and Wazuh).
// All API text is rendered as text; React escapes it.
import { Badge } from '@/components/ui/badge';
import { NOW, REAL, SEED, type Host } from '@/data';
import { cn } from '@/lib/utils';

export const ago = (iso: string) => {
  const m = Math.max(1, Math.round((NOW - Date.parse(iso)) / 60000));
  return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

const SEV: Record<string, string> = {
  critical: 'bg-[#ffd7d9] text-[#a2191f]', high: 'bg-[#ffd6e8] text-[#9f1853]', medium: 'bg-[#e8daff] text-[#6929c4]', low: 'bg-[#d0e2ff] text-[#0043ce]', informational: 'bg-[#e0e0e0] text-[#393939]',
};
const SEV_LABEL: Record<string, string> = { critical: 'Sev 1', high: 'Sev 2', medium: 'Sev 3', low: 'Sev 4', informational: 'Info' };
export function CarbonTag({ tone, children, className }: { tone: string; children: React.ReactNode; className?: string }) {
  return <span className={cn('inline-block rounded-full px-2 py-px font-plex text-xs', tone, className)}>{children}</span>;
}
export function SevTag({ sev }: { sev: string }) {
  return <CarbonTag tone={SEV[sev] ?? SEV.informational}>{SEV_LABEL[sev] ?? sev}</CarbonTag>;
}

export function CarbonButton({ children, tone = 'primary', onClick, pill }: { children: React.ReactNode; tone?: 'primary' | 'danger' | 'secondary' | 'ghost'; onClick?: () => void; pill?: string }) {
  const t = { primary: 'bg-[#0f62fe] text-white', danger: 'bg-[#da1e28] text-white', secondary: 'bg-[#393939] text-white', ghost: 'bg-transparent text-[#0f62fe] px-2' }[tone];
  return (
    <button type="button" onClick={onClick} className={cn('inline-flex min-h-9 items-center gap-2 px-3.5 font-plex text-[13px]', t)}>
      {children}
      {pill ? <span className="rounded-lg bg-[#ffb784] px-1.5 text-[11px] text-[#3e1a00]">{pill}</span> : null}
    </button>
  );
}

export function HostsTableView({ rows, masked, compact, title = 'Hosts', count, chips }: { rows: Host[]; masked?: boolean; compact?: boolean; title?: string; count?: string; chips?: React.ReactNode }) {
  return (
    <div className="bg-white font-plex text-[13px] text-[#161616]">
      <div className="mb-2.5 flex flex-wrap items-baseline gap-2.5">
        <h4 className="m-0 text-xl font-normal">{title}</h4>
        {count ? <span className="text-xs text-[#525252]">{count}</span> : null}
        <span className="flex-1" />
        {chips}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr className="bg-[#e0e0e0] text-left">
              <th className="px-2.5 py-2 font-semibold">Hostname</th>
              {!compact ? <th className="px-2.5 py-2 font-semibold max-sm:hidden">OS</th> : null}
              <th className="px-2.5 py-2 font-semibold">Owner</th>
              <th className="px-2.5 py-2 font-semibold">Risk</th>
              <th className="px-2.5 py-2 font-semibold">Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((h, i) => (
              <tr key={h.id} className={cn('border-b border-[#e0e0e0]', i === 0 && 'bg-[#e5f0ff]')}>
                <td className="px-2.5 py-2 whitespace-nowrap">{h.hostname}</td>
                {!compact ? <td className="px-2.5 py-2 whitespace-nowrap max-sm:hidden">{h.os}</td> : null}
                <td className="px-2.5 py-2 whitespace-nowrap">{masked ? <span className="tracking-[2px] text-[#8d8d8d]">••••••</span> : h.owner.split('@')[0]}</td>
                <td className="px-2.5 py-2">
                  <span className="inline-flex items-center gap-1.5">
                    <i className="relative inline-block h-1 w-10 bg-[#e0e0e0]"><b className="absolute inset-y-0 left-0" style={{ width: `${h.risk_score}%`, background: h.risk_score >= 80 ? '#da1e28' : h.risk_score >= 50 ? '#ff832b' : '#24a148' }} /></i>
                    {h.risk_score}
                  </span>
                </td>
                <td className="px-2.5 py-2"><CarbonTag tone={h.status === 'isolated' ? SEV.critical : 'bg-[#a7f0ba] text-[#0e6027]'}>{h.status === 'isolated' ? 'contained' : 'active'}</CarbonTag></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function AlertCard({ a, button, highlight }: { a: { severity: string; title: string; description: string; hostname: string; technique: string; created_at: string }; button?: React.ReactNode; highlight?: 'severity' }) {
  const border = { critical: '#da1e28', high: '#d02670', medium: '#8a3ffc', low: '#0f62fe' }[a.severity] ?? '#8d8d8d';
  return (
    <div className="w-full bg-[#f4f4f4] px-3.5 py-3 font-plex text-[13px] text-[#161616]" style={{ borderLeft: `3px solid ${border}` }}>
      <div className="flex flex-wrap items-center gap-2 font-semibold">
        <span className={cn(highlight === 'severity' && 'rounded outline-2 outline-offset-2 outline-amber-500 outline-dashed')}><SevTag sev={a.severity} /></span>
        <span className="[overflow-wrap:anywhere]">{a.title}</span>
      </div>
      <p className="my-1.5 [overflow-wrap:anywhere]">{a.description}</p>
      <div className="flex flex-wrap items-center gap-3 text-xs text-[#525252]">
        <span>{a.hostname}</span><span>{a.technique}</span><span>{ago(a.created_at)}</span>{button}
      </div>
    </div>
  );
}

export function RiskCardView({ host, caption, highlight }: { host: Host; caption: string; highlight?: boolean }) {
  return (
    <div className="w-full max-w-[340px] bg-[#f4f4f4] px-4 py-3.5 font-plex text-[#161616]">
      <div className="flex items-center justify-between">
        <h4 className="m-0 text-lg font-normal">{host.hostname}</h4>
        <CarbonTag tone={SEV.critical}>critical</CarbonTag>
      </div>
      <div className={cn('mt-0.5 mb-2.5 min-h-5 text-[13px] text-[#525252]', highlight && 'rounded-sm outline-2 outline-offset-2 outline-amber-500 outline-dashed')}>{caption}</div>
      <div className="text-[40px] leading-none font-light">{host.risk_score}<small className="text-sm text-[#525252]"> / 100</small></div>
      <div className="mt-2 h-1 bg-[#e0e0e0]"><i className="block h-full bg-[#0f62fe]" style={{ width: `${host.risk_score}%` }} /></div>
    </div>
  );
}

const DD_SEV: Record<string, 'destructive' | 'warning' | 'secondary' | 'outline' | 'aqua'> = { Critical: 'destructive', High: 'destructive', Medium: 'warning', Low: 'secondary', Info: 'outline' };
/** Facet's neutral element on DefectDojo's real data. */
export function FindingsTable({ limit = 6, compact }: { limit?: number; compact?: boolean }) {
  const f = REAL.defectdojo.findings;
  const counts = ['Critical', 'High', 'Medium', 'Low', 'Info'].map((s) => [s, f.filter((x) => x.severity === s).length] as const);
  return (
    <div className="text-sm">
      {!compact ? (
        <div className="mb-3 grid grid-cols-5 gap-px overflow-hidden rounded-md border bg-border">
          {counts.map(([s, n]) => (
            <div key={s} className="bg-card px-2.5 py-2">
              <div className="text-lg font-semibold">{n}</div>
              <div className="text-muted-foreground text-xs">{s}</div>
            </div>
          ))}
        </div>
      ) : null}
      <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-muted-foreground text-left text-xs">
            <tr><th className="px-3 py-2 font-medium">Finding</th><th className="px-3 py-2 font-medium">Severity</th>{!compact ? <th className="px-3 py-2 font-medium max-sm:hidden">Where</th> : null}</tr>
          </thead>
          <tbody>
            {[...f].sort((a, b) => order(a.severity) - order(b.severity)).slice(0, limit).map((x) => (
              <tr key={x.id} className="border-t">
                <td className="px-3 py-2">{x.title}</td>
                <td className="px-3 py-2"><Badge variant={DD_SEV[x.severity] ?? 'outline'}>{x.severity}</Badge></td>
                {!compact ? <td className="text-muted-foreground px-3 py-2 font-mono text-xs max-sm:hidden">{x.file_path}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
const order = (s: string) => ['Critical', 'High', 'Medium', 'Low', 'Info'].indexOf(s);

/** Facet's neutral element on Wazuh's real data. */
export function AgentsTable({ limit = 6 }: { limit?: number }) {
  const a = [...REAL.wazuh.agents].sort((x, y) => (x.status === 'active' ? -1 : 0) - (y.status === 'active' ? -1 : 0));
  return (
    <div className="overflow-x-auto rounded-md border text-sm">
      <table className="w-full">
        <thead className="bg-muted/50 text-muted-foreground text-left text-xs"><tr><th className="px-3 py-2 font-medium">Agent</th><th className="px-3 py-2 font-medium">Status</th><th className="px-3 py-2 font-medium max-sm:hidden">Group</th></tr></thead>
        <tbody>
          {a.slice(0, limit).map((x) => (
            <tr key={x.id} className="border-t">
              <td className="px-3 py-2">{x.name}<span className="text-muted-foreground ml-2 text-xs">{x.os ?? ''}</span></td>
              <td className="px-3 py-2"><Badge variant={x.status === 'active' ? 'success' : 'secondary'}>{x.status.replace('_', ' ')}</Badge></td>
              <td className="text-muted-foreground px-3 py-2 text-xs max-sm:hidden">{(x.group ?? []).filter((g) => g !== 'default').join(', ')}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PeopleTable({ account }: { account: 'acme-bank' | 'borealis-cu' }) {
  const d = SEED[account];
  return (
    <div className="overflow-x-auto rounded-md border text-sm">
      <table className="w-full">
        <thead className="bg-muted/50 text-muted-foreground text-left text-xs"><tr><th className="px-3 py-2 font-medium">Name</th><th className="px-3 py-2 font-medium">Email</th><th className="px-3 py-2 font-medium">Sessions</th></tr></thead>
        <tbody>{d.users.slice(0, 5).map((u) => <tr key={u.id} className="border-t"><td className="px-3 py-2">{u.display_name}</td><td className="text-muted-foreground px-3 py-2">{u.email}</td><td className="px-3 py-2">{u.active_sessions}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

export function NotAvailable({ title, why }: { title: string; why: string }) {
  return (
    <div className="bg-[#f4f4f4] p-6 text-center font-plex text-[13px] text-[#525252]">
      <b className="mb-1 block text-[15px] text-[#161616]">{title}</b>{why}
    </div>
  );
}
