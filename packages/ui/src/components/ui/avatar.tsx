import * as React from 'react';
import { cn } from '../../lib/utils';

/** shadcn/ui's Avatar without an image loader: initials in a circle, for people signed in with an IdP. */
function Avatar({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="avatar" className={cn('relative flex size-8 shrink-0 overflow-hidden rounded-full', className)} {...props} />;
}
function AvatarFallback({ className, ...props }: React.ComponentProps<'span'>) {
  return <span data-slot="avatar-fallback" className={cn('bg-muted text-muted-foreground flex size-full items-center justify-center rounded-full text-xs font-medium', className)} {...props} />;
}
/** Up to two initials from a name or an email address. */
function initials(name: string): string {
  const words = name.split('@')[0]?.split(/[\s._-]+/).filter(Boolean) ?? [];
  return words.slice(0, 2).map((w) => w.charAt(0).toUpperCase()).join('') || '?';
}
export { Avatar, AvatarFallback, initials };
