// Where the company's component is showing, so the same component can fit both places. In the company's
// own app nothing changes. Inside an AI agent the host says how wide the frame is, its theme and its
// platform; below COMPACT_WIDTH (or on a phone) the component should show its compact form, such as fewer
// columns. This only shapes the layout: Cordon still decides every row, field and action.

export interface CordonLayout {
  /** 'app' in the company's own app, 'agent' inside an MCP host such as Claude. */
  readonly surface: 'app' | 'agent';
  /** Width available to the component, in CSS pixels, when known. */
  readonly width: number | undefined;
  /** Show the compact form: narrow frame or a phone. */
  readonly compact: boolean;
  readonly theme: 'light' | 'dark' | undefined;
  readonly platform: 'web' | 'desktop' | 'mobile' | undefined;
  /** Touch input: make tap targets at least 44px. */
  readonly touch: boolean;
}

export const COMPACT_WIDTH = 640;
export const APP_LAYOUT: CordonLayout = { surface: 'app', width: undefined, compact: false, theme: undefined, platform: undefined, touch: false };

/** A client that knows its layout (the MCP App client does). */
export interface CordonLayoutSource {
  layout(): CordonLayout;
  onLayout(fn: (layout: CordonLayout) => void): () => void;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);

/** Reads the MCP Apps host context (`app.getHostContext()`); `frameWidth` is the page's own width, if known. */
export function layoutFromHost(ctx: unknown, frameWidth?: number): CordonLayout {
  const c = (ctx ?? {}) as { containerDimensions?: { width?: unknown; maxWidth?: unknown }; theme?: unknown; platform?: unknown; deviceCapabilities?: { touch?: unknown } };
  const width = num(c.containerDimensions?.width) ?? num(frameWidth) ?? num(c.containerDimensions?.maxWidth);
  const platform = c.platform === 'web' || c.platform === 'desktop' || c.platform === 'mobile' ? c.platform : undefined;
  const theme = c.theme === 'light' || c.theme === 'dark' ? c.theme : undefined;
  return {
    surface: 'agent',
    width,
    compact: platform === 'mobile' || (width !== undefined && width < COMPACT_WIDTH),
    theme,
    platform,
    touch: c.deviceCapabilities?.touch === true || platform === 'mobile',
  };
}

export const isLayoutSource = (client: unknown): client is CordonLayoutSource =>
  typeof (client as Partial<CordonLayoutSource> | null)?.layout === 'function' && typeof (client as Partial<CordonLayoutSource>).onLayout === 'function';

/** The layout for any client: the host's inside an agent, APP_LAYOUT in the company's app. */
export const layoutOf = (client: unknown): CordonLayout => (isLayoutSource(client) ? client.layout() : APP_LAYOUT);
