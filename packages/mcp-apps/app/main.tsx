// The widget app an MCP host renders for a Facet tool. It holds no token and has no network: it asks the
// MCP server (through the host bridge) for the payload the Render Gate produced for this person, renders
// it with the shared shadcn renderer, and sends confirmed actions to the Action Gate the same way.
import { App } from '@modelcontextprotocol/ext-apps';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ActionOutcome, UiPayload } from '@facet/contract';
import { WidgetView } from '@facet/ui';
import './app.css';

const ACT_TOOL = 'facet_act';
const PAYLOAD_TOOL = 'facet_payload';

const app = new App({ name: 'facet-widget', version: '0.7.0' }, {}, { autoResize: true });
type Listener = (renderId: string) => void;
let listener: Listener | undefined;
let pending: string | undefined;
app.ontoolresult = (result) => {
  const sc = result.structuredContent as { renderId?: unknown } | undefined;
  if (typeof sc?.renderId !== 'string') return;
  if (listener === undefined) pending = sc.renderId;
  else listener(sc.renderId);
};

function Widget() {
  const [payload, setPayload] = useState<UiPayload | undefined>();
  const [note, setNote] = useState('Loading…');
  useEffect(() => {
    listener = (renderId) => {
      void app.callServerTool({ name: PAYLOAD_TOOL, arguments: { renderId } }).then((r) => {
        const p = (r.structuredContent as { payload?: UiPayload } | undefined)?.payload;
        if (r.isError === true || p === undefined) setNote('This view expired. Ask again.');
        else setPayload(p);
      });
    };
    if (pending !== undefined) listener(pending);
    return () => {
      listener = undefined;
    };
  }, []);
  if (payload === undefined) return <p className="text-muted-foreground p-3 text-sm">{note}</p>;
  const onAct = async (action: { capability: string }, input: Record<string, unknown>): Promise<ActionOutcome> => {
    const r = await app.callServerTool({ name: ACT_TOOL, arguments: { capability: action.capability, input } });
    const out = (r.structuredContent as { outcome?: ActionOutcome } | undefined)?.outcome;
    return out ?? { outcome: 'failed', reason: 'No answer from Cordon.', rule: 'mcp:no-answer' };
  };
  return <WidgetView payload={payload} onAct={onAct} />;
}

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<StrictMode><Widget /></StrictMode>);
await app.connect();
