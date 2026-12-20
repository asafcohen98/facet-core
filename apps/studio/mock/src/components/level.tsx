import { LEVELS, type Level } from '@/data';
import { cn } from '@/lib/utils';

const DOT = ['bg-zinc-300 dark:bg-zinc-600', 'bg-violet-500', 'bg-amber-500', 'bg-primary'];
export const levelDot = (l: Level) => DOT[l];

export function LevelBadge({ level, inherited, className, short }: { level: Level; inherited?: boolean; className?: string; short?: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap', level === 0 ? 'text-muted-foreground' : 'text-foreground', inherited && 'border-dashed bg-transparent opacity-75', !inherited && 'bg-background', className)}>
      <span className={cn('size-1.5 rounded-full', DOT[level])} />
      {short ? LEVELS[level].short : LEVELS[level].label}
    </span>
  );
}
