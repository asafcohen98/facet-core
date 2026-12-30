import type * as React from 'react';

/** The top of every console page: its title, one line on what it is for, and its page-wide actions. */
export function PageHeader({ title, description, actions }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <header data-slot="page-header" data-testid="page-header" className="flex flex-wrap items-end justify-between gap-3">
      <div className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description !== undefined && <p className="text-muted-foreground max-w-[80ch] text-sm">{description}</p>}
      </div>
      {actions !== undefined && <div data-slot="page-header-actions" className="flex flex-wrap gap-2 print:hidden">{actions}</div>}
    </header>
  );
}

/** A heading inside a page, above a group of cards. */
export function SectionHeader({ title, description, actions }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div data-slot="section-header" className="grid gap-1">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-xl font-semibold">{title}</h2>
        {actions}
      </div>
      {description !== undefined && <p className="text-muted-foreground text-sm">{description}</p>}
    </div>
  );
}
