import { cn } from '@/lib/utils';

/** Facet mark: a cut stone seen from the side. One API, many faces. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn('size-8 shrink-0', className)} aria-hidden="true">
      <rect width="32" height="32" rx="8" className="fill-[#0b2a33] dark:fill-[#0e3a45]" />
      <path d="M8.5 12.5 12 8h8l3.5 4.5z" fill="#cffafe" />
      <path d="M12 8 16 12.5 20 8z" fill="#a5f3fc" />
      <path d="M8.5 12.5h7.5L16 25.5z" fill="#22d3ee" />
      <path d="M16 12.5h7.5L16 25.5z" fill="#0891b2" />
      <path d="M12.6 12.5 16 25.5l3.4-13z" fill="#67e8f9" opacity=".9" />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn('flex items-center gap-2.5', className)}>
      <LogoMark />
      <span className="flex items-baseline gap-1.5">
        <span className="text-[17px] font-semibold tracking-[-0.035em]">facet</span>
        <span className="text-muted-foreground text-xs font-medium">Studio</span>
      </span>
    </span>
  );
}
