import { describe, expect, it } from 'vitest';
import { widgetEntry } from './root';

const widget = { file: '/app/src/AlertsTable.tsx', exportName: 'AlertsTable', route: '/teams/northwind/alerts', pattern: '/teams/:teamId/alerts' };

describe('widgetEntry', () => {
  it('keeps the providers and start-up code, and swaps a browser router for a memory router at the widget', () => {
    const main = `import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { queryClient } from './query';
import { track } from './telemetry';
track('app_loaded');
createRoot(document.getElementById('app')!).render(
  <QueryClientProvider client={queryClient}>
    <BrowserRouter basename="/portal">
      <App />
    </BrowserRouter>
  </QueryClientProvider>,
);`;
    const e = widgetEntry('/app/src/main.tsx', main, widget, 'virtual:cordon-runtime');
    expect(e.router).toBe('BrowserRouter');
    expect(e.mountId).toBe('app');
    const lines = e.code.split('\n');
    expect(lines[0]).toBe('import "virtual:cordon-runtime";');
    expect(e.code).toContain('import { AlertsTable as __CordonWidget } from "/app/src/AlertsTable.tsx";');
    expect(e.code).toContain('from "react-router-dom";');
    expect(e.code).toContain('<QueryClientProvider client={queryClient}>');
    expect(e.code).toContain('<__CordonMemoryRouter initialEntries={["/teams/northwind/alerts"]}><__CordonRoutes><__CordonRoute path="/teams/:teamId/alerts" element={<__CordonWidget />} /></__CordonRoutes></__CordonMemoryRouter>');
    expect(e.code).not.toContain('<BrowserRouter');
    expect(e.code).toContain('from "/app/src/query"');
    expect(e.code).toContain("track('app_loaded');");
  });

  it('swaps a data router for a memory one', () => {
    const main = `import { createRoot } from 'react-dom/client';
import { RouterProvider } from 'react-router';
import { router } from './router';
createRoot(document.getElementById('root')!).render(<RouterProvider router={router} />);`;
    const e = widgetEntry('/app/src/main.tsx', main, widget, 'virtual:cordon-runtime');
    expect(e.router).toBe('RouterProvider');
    expect(e.code).toContain('<RouterProvider router={__cordonCreateMemoryRouter([{ path: "/teams/:teamId/alerts", element: <__CordonWidget /> }], { initialEntries: ["/teams/northwind/alerts"] })} />');
  });

  it('with no router, puts the widget where the app was, inside the providers', () => {
    const main = `import { createRoot } from 'react-dom/client';
import { Store } from './store';
import { App } from './App';
const root = createRoot(document.getElementById('root')!);
root.render(
  <Store>
    <App />
  </Store>,
);`;
    const e = widgetEntry('/app/src/main.tsx', main, { ...widget, pattern: undefined }, 'virtual:cordon-runtime');
    expect(e.router).toBe('none');
    expect(e.code).toMatch(/<Store>\s*<__CordonWidget \/>\s*<\/Store>/);
  });

  it('says what to do when the file does not mount the app', () => {
    expect(() => widgetEntry('/app/src/index.ts', 'export const x = 1;', widget, 'r')).toThrow(/found no root.render/);
  });
});

describe('a root that renders one tree in development and another in production', () => {
  it('uses the production one', async () => {
    const { widgetEntry: entry } = await import('./root');
    const src = `import { createRoot } from 'react-dom/client';
import { StrictMode } from 'react';
import { App } from './App';
createRoot(document.getElementById('root')!).render(import.meta.env.DEV ? (<StrictMode><App /></StrictMode>) : (<App />));`;
    const e = entry('/app/src/main.tsx', src, { file: '/app/src/Widget.tsx', exportName: 'Widget', route: '/w' }, 'r');
    expect(e.router).toBe('none');
    expect(e.code).toContain(': (<__CordonWidget />)');
  });
});

describe('assets Vite keeps apart', () => {
  it('go into the page as data URLs, with their #fragment kept', async () => {
    const { inlineAssets } = await import('./build');
    const css = "@font-face{src:url(/assets/m-1.svg#montserrat) format('svg'),url(./assets/m-1.svg)}";
    expect(inlineAssets(css, [['assets/m-1.svg', 'data:image/svg+xml;base64,AA==']])).toBe("@font-face{src:url(data:image/svg+xml;base64,AA==#montserrat) format('svg'),url(data:image/svg+xml;base64,AA==)}");
  });
});

describe('old font formats', () => {
  it('are left out when the font comes as WOFF too', async () => {
    const { trimFontFallbacks } = await import('./build');
    const css = "@font-face{font-family:G;src:url(a.eot);src:url(a.eot?#iefix) format('embedded-opentype'),url(a.woff2) format('woff2'),url(a.woff) format('woff'),url(a.ttf) format('truetype'),url(a.svg#g) format('svg')}@font-face{font-family:H;src:url(h.ttf) format('truetype')}";
    expect(trimFontFallbacks(css)).toBe("@font-face{font-family:G;src:url(a.woff2) format('woff2'),url(a.woff) format('woff')}@font-face{font-family:H;src:url(h.ttf) format('truetype')}");
  });

  it('reads declarations made of data URLs, which hold ; and ,', async () => {
    const { trimFontFallbacks } = await import('./build');
    const css = '.a{color:red}@font-face{font-family:V;src:url(data:application/vnd.ms-fontobject;base64,AA==);src:url(data:application/vnd.ms-fontobject;base64,AA==)format("embedded-opentype"),url(data:font/woff;base64,BB==)format("woff"),url(data:image/svg+xml;base64,CC==#v)format("svg");font-weight:400}';
    expect(trimFontFallbacks(css)).toBe('.a{color:red}@font-face{font-family:V;src:url(data:font/woff;base64,BB==)format("woff");font-weight:400}');
  });
});
