// The widget app an MCP host renders for a Facet tool. It holds no token and has no network: it asks the
// MCP server (through the host bridge) for the payload the Render Gate produced for this person, renders
// it with the shared shadcn renderer, and sends confirmed actions to the Action Gate the same way. While it
// is open it watches the company's change counter and renders again when flags, policy or the manifest
// change, so a button that is no longer allowed disappears without anyone clicking it.
import { App } from '@modelcontextprotocol/ext-apps';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ActionOutcome, UiPayload } from '@facet/contract';
import { WidgetView } from '@facet/ui';
import './app.css';

const ACT_TOOL = 'facet_act';
const PAYLOAD_TOOL = 'facet_payload';
const VERSION_TOOL = 'facet_version';
const REFRESH_TOOL = 'facet_refresh';
const WATCH_MS = 3000;
// The open view's key, from the tool result's _meta (the host gives it to this page, not to the model).
// Cordon refuses every call below without it.
const VIEW_META = 'cordon/view';
let view = '';

const app = new App({ name: 'facet-widget', version: '0.7.0' }, {}, { autoResize: true });
type Listener = (renderId: string) => void;
let listener: Listener | undefined;
let pending: string | undefined;
app.ontoolresult = (result) => {
  const key = (result._meta as Record<string, unknown> | undefined)?.[VIEW_META];
  if (typeof key === 'string') view = key;
  const sc = result.structuredContent as { renderId?: unknown } | undefined;
  if (typeof sc?.renderId !== 'string') return;
  if (listener === undefined) pending = sc.renderId;
  else listener(sc.renderId);
};

function Widget() {
  const [payload, setPayload] = useState<UiPayload | undefined>();
  const [note, setNote] = useState('Loading…');
  const [updated, setUpdated] = useState(false);
  useEffect(() => {
    listener = (renderId) => {
      void app.callServerTool({ name: PAYLOAD_TOOL, arguments: { renderId, view } }).then((r) => {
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
  // Watch for changes while the widget is open.
  const renderId = payload?.renderId;
  useEffect(() => {
    if (renderId === undefined) return undefined;
    let seen: number | undefined;
    let stopped = false;
    const version = async () => ((await app.callServerTool({ name: VERSION_TOOL, arguments: { view } })).structuredContent as { version?: number } | undefined)?.version;
    const tick = async () => {
      const v = await version().catch(() => undefined);
      if (stopped || v === undefined) return;
      if (seen === undefined) seen = v;
      else if (v !== seen) {
        seen = v;
        const r = await app.callServerTool({ name: REFRESH_TOOL, arguments: { renderId, view } });
        const p = (r.structuredContent as { payload?: UiPayload } | undefined)?.payload;
        if (!stopped && p !== undefined) {
          setPayload(p);
          setUpdated(true);
        }
      }
    };
    void tick();
    const t = setInterval(() => void tick(), WATCH_MS);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [renderId]);
  if (payload === undefined) return <p className="text-muted-foreground p-3 text-sm">{note}</p>;
  const onAct = async (action: { capability: string }, input: Record<string, unknown>): Promise<ActionOutcome> => {
    const r = await app.callServerTool({ name: ACT_TOOL, arguments: { capability: action.capability, input, view } });
    const out = (r.structuredContent as { outcome?: ActionOutcome } | undefined)?.outcome;
    return out ?? { outcome: 'failed', reason: 'No answer from Cordon.', rule: 'mcp:no-answer' };
  };
  return (
    <>
      {updated && <p className="text-approval px-3 pt-2 text-xs" data-testid="live-update">Updated: the company&apos;s flags or policy changed.</p>}
      <WidgetView payload={payload} onAct={onAct} />
    </>
  );
}

const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<StrictMode><Widget /></StrictMode>);
await app.connect();
