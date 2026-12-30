// A saved screen, shown as the person saw it: the same panel, rows, masked fields and buttons, drawn from
// the payload kept in the log (its hash matches the entry). The raw payload is one click away for auditors.
import { useState } from 'react';
import { UiPayload } from '@facet/contract';
import { Button, WidgetView } from '@facet/ui';
import { CodeBlock } from './components/feedback';

const inert = async () => ({ outcome: 'blocked' as const, reason: 'This is a saved screen.', rule: 'replay' });

export function Replay({ body, testId }: { body: unknown; testId?: string }) {
  const [raw, setRaw] = useState(false);
  const parsed = UiPayload.safeParse(body);
  if (!parsed.success || raw) {
    return (
      <div className="grid gap-2">
        {parsed.success && <Button size="sm" variant="outline" className="justify-self-start" onClick={() => setRaw(false)}>Show the screen</Button>}
        <CodeBlock className="max-h-[60vh]" data-testid={testId}>{JSON.stringify(body, null, 2)}</CodeBlock>
      </div>
    );
  }
  return (
    <div className="grid gap-2" data-testid={testId === undefined ? undefined : `${testId}-screen`}>
      <div className="max-h-[60vh] overflow-auto rounded-lg border p-2"><WidgetView payload={parsed.data} onAct={inert} replay /></div>
      <Button size="sm" variant="link" className="h-auto justify-self-start p-0 text-xs" onClick={() => setRaw(true)} data-testid={testId === undefined ? undefined : `${testId}-raw`}>Show the raw payload</Button>
    </div>
  );
}
