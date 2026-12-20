import * as React from 'react';
import { Toaster } from 'sonner';
import { Activity, Boxes, Code2, LayoutDashboard, Menu, Plug, Search, ShieldCheck, SlidersHorizontal, Sparkles, X } from 'lucide-react';
import { Logo } from '@/components/brand';
import { Button } from '@/components/ui/button';
import { CommandDialog, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandShortcut } from '@/components/ui/command';
import { Kbd } from '@/components/ui/misc';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ELEMENTS, PEOPLE, REVIEW, me } from '@/data';
import { cn } from '@/lib/utils';
import { useRoute, useStore } from '@/store';
import { Overview } from '@/pages/overview';
import { Sources } from '@/pages/sources';
import { Elements, ElementDetail } from '@/pages/elements';
import { Review } from '@/pages/review';
import { Access } from '@/pages/access';
import { Embed } from '@/pages/embed';
import { ActivityPage } from '@/pages/activity';

export const NAV = [
  { group: 'Build', items: [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard, key: 'o' },
    { id: 'sources', label: 'Sources', icon: Plug, key: 's' },
    { id: 'elements', label: 'Elements', icon: Boxes, key: 'e' },
    { id: 'review', label: 'Needs review', icon: Sparkles, key: 'r' },
  ] },
  { group: 'Control', items: [{ id: 'access', label: 'Access', icon: SlidersHorizontal, key: 'a' }] },
  { group: 'Ship', items: [
    { id: 'embed', label: 'Embed and preview', icon: Code2, key: 'p' },
    { id: 'activity', label: 'Activity', icon: Activity, key: 'l' },
  ] },
];
const ALL = NAV.flatMap((g) => g.items);

export function App() {
  const [route, go] = useRoute();
  const { s, set, reset } = useStore();
  const [palette, setPalette] = React.useState(false);
  const [drawer, setDrawer] = React.useState(false);
  const reviewLeft = REVIEW.filter((r) => !s.decided[r.id]).length;
  const active = route.startsWith('el-') ? 'elements' : route;

  React.useEffect(() => {
    let g = false;
    const onKey = (e: KeyboardEvent) => {
      const typing = /INPUT|TEXTAREA/.test((e.target as HTMLElement)?.tagName ?? '');
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((o) => !o); return; }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === '/') { e.preventDefault(); setPalette(true); return; }
      if (g) { g = false; const it = ALL.find((x) => x.key === e.key); if (it) go(it.id); return; }
      if (e.key === 'g') { g = true; setTimeout(() => (g = false), 1200); }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [go]);
  React.useEffect(() => setDrawer(false), [route]);

  const page = route.startsWith('el-') ? <ElementDetail id={route.slice(3)} />
    : ({ overview: <Overview />, sources: <Sources />, elements: <Elements />, review: <Review />, access: <Access />, embed: <Embed />, activity: <ActivityPage /> } as Record<string, React.ReactNode>)[route] ?? <Overview />;
  const title = route.startsWith('el-') ? ELEMENTS.find((x) => `el-${x.id}` === route)?.name : ALL.find((x) => x.id === route)?.label;

  const sidebar = (
    <nav className="flex h-full flex-col gap-1 p-3" aria-label="Studio">
      <div className="flex items-center justify-between px-2 pt-1 pb-3">
        <Logo />
        <Button variant="ghost" size="icon" className="md:hidden" onClick={() => setDrawer(false)} aria-label="Close menu"><X /></Button>
      </div>
      <button type="button" className="bg-background hover:bg-accent mb-2 flex items-center gap-2.5 rounded-lg border p-2 text-left text-sm shadow-xs">
        <span className="bg-foreground text-background grid size-8 place-items-center rounded-md text-sm font-bold">D</span>
        <span className="min-w-0 flex-1"><span className="block truncate font-medium">Demo workspace</span><span className="text-muted-foreground block text-xs">DefectDojo, Wazuh, Halvard</span></span>
      </button>
      {NAV.map((g) => (
        <div key={g.group} className="mt-2">
          <div className="text-muted-foreground px-2 pb-1 text-xs font-medium">{g.group}</div>
          {g.items.map((it) => (
            <a key={it.id} href={`#${it.id}`} aria-current={active === it.id ? 'page' : undefined}
              className={cn('flex h-9 items-center gap-2.5 rounded-md px-2 text-sm text-zinc-700 hover:bg-accent hover:text-foreground dark:text-zinc-300', active === it.id && 'bg-accent text-foreground font-medium')}>
              <it.icon className={cn('size-4', active === it.id ? 'text-primary-strong' : 'text-muted-foreground')} />
              <span className="flex-1">{it.label}</span>
              {it.id === 'review' && reviewLeft ? <span className="bg-primary text-primary-foreground rounded-md px-1.5 text-xs font-semibold leading-5">{reviewLeft}</span> : null}
            </a>
          ))}
        </div>
      ))}
      <div className="mt-auto flex items-center gap-2.5 rounded-lg p-2 text-sm hover:bg-accent">
        <span className="bg-muted grid size-8 place-items-center rounded-md border text-xs font-semibold">LO</span>
        <span className="min-w-0"><span className="block font-medium">{me.name}</span><span className="text-muted-foreground block truncate text-xs">{me.email}</span></span>
      </div>
    </nav>
  );

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex min-h-svh">
        <aside className="bg-sidebar border-sidebar-border sticky top-0 hidden h-svh w-64 shrink-0 border-r md:block">{sidebar}</aside>
        {drawer ? (
          <div className="fixed inset-0 z-40 md:hidden">
            <button type="button" aria-label="Close menu" className="absolute inset-0 bg-black/50" onClick={() => setDrawer(false)} />
            <aside className="bg-sidebar animate-in slide-in-from-left absolute inset-y-0 left-0 w-72 border-r shadow-lg">{sidebar}</aside>
          </div>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="bg-background/85 sticky top-0 z-30 flex h-14 items-center gap-3 border-b px-4 backdrop-blur md:px-6">
            <Button variant="ghost" size="icon" className="-ml-2 md:hidden" onClick={() => setDrawer(true)} aria-label="Open menu"><Menu /></Button>
            <div className="text-muted-foreground flex min-w-0 items-center gap-2 text-sm">
              <span className="hidden sm:inline">Demo workspace</span>
              <span className="hidden sm:inline">/</span>
              {route.startsWith('el-') ? <><a href="#elements" className="hover:text-foreground hidden sm:inline">Elements</a><span className="hidden sm:inline">/</span></> : null}
              <span className="text-foreground truncate font-medium">{title}</span>
            </div>
            <span className="flex-1" />
            <Button variant="outline" className="text-muted-foreground h-9 w-9 justify-start gap-2 px-2.5 sm:w-56" onClick={() => setPalette(true)} aria-label="Search">
              <Search /><span className="hidden flex-1 text-left font-normal sm:inline">Search…</span><Kbd className="hidden sm:inline-flex">⌘K</Kbd>
            </Button>
          </header>
          <main className="mx-auto w-full max-w-[1200px] flex-1 px-4 py-6 md:px-8 md:py-8">{page}</main>
          <footer className="text-muted-foreground px-6 pb-6 text-center text-xs">Clickable mock-up (M7a). DefectDojo and Wazuh data come from their real APIs; Halvard is a fictional demo vendor; usage counts are sample numbers.</footer>
        </div>
      </div>
      <CommandDialog open={palette} onOpenChange={setPalette}>
        <CommandInput placeholder="Go to a page, an element or a customer…" />
        <CommandList>
          <CommandEmpty>Nothing matches.</CommandEmpty>
          <CommandGroup heading="Pages">
            {ALL.map((it) => <CommandItem key={it.id} onSelect={() => { setPalette(false); go(it.id); }}><it.icon />{it.label}<CommandShortcut>g {it.key}</CommandShortcut></CommandItem>)}
          </CommandGroup>
          <CommandGroup heading="Elements">
            {ELEMENTS.map((el) => <CommandItem key={el.id} onSelect={() => { setPalette(false); go(`el-${el.id}`); }}><Boxes />{el.name}</CommandItem>)}
          </CommandGroup>
          <CommandGroup heading="Preview as">
            {PEOPLE.map((p) => <CommandItem key={p.id} onSelect={() => { set((x) => ({ ...x, person: p.id })); setPalette(false); go('embed'); }}><ShieldCheck />Preview as {p.name}</CommandItem>)}
          </CommandGroup>
          <CommandGroup heading="Demo">
            <CommandItem onSelect={() => { setPalette(false); reset(); go('overview'); }}><Sparkles />Start the demo over</CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandDialog>
      <Toaster position="bottom-right" richColors={false} closeButton />
    </TooltipProvider>
  );
}
