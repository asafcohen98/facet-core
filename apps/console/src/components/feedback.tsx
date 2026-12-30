import type * as React from 'react';
import { CircleAlert } from 'lucide-react';
import { Alert, AlertDescription, cn } from '@facet/ui';

/** A read or a step that failed, at the top of what it affects. */
export function ErrorAlert({ children, className, ...props }: React.ComponentProps<'div'>) {
  return (
    <Alert variant="destructive" className={className} {...props}>
      <CircleAlert aria-hidden />
      <AlertDescription className="text-deny">{children}</AlertDescription>
    </Alert>
  );
}

/** What a list or card shows when it has nothing in it yet, in one line. */
export function EmptyState({ className, ...props }: React.ComponentProps<'p'>) {
  return <p data-slot="empty-state" className={cn('text-muted-foreground text-sm', className)} {...props} />;
}

/** The result of a step the person just took, under the control that took it. */
export function ResultMessage({ ok, className, ...props }: React.ComponentProps<'p'> & { ok: boolean }) {
  return <p data-slot="result-message" data-ok={ok} role="status" className={cn('text-sm', ok ? 'text-allow' : 'text-deny', className)} {...props} />;
}

/** Code, YAML or a payload to read or copy, in the brand's mono face. */
export function CodeBlock({ className, ...props }: React.ComponentProps<'pre'>) {
  return <pre data-slot="code-block" className={cn('bg-muted overflow-auto rounded-md p-3 text-xs leading-relaxed', className)} {...props} />;
}
