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

describe('a React Router 5 app', () => {
  const saleorLike = `import { ApolloProvider } from '@apollo/client';
import { createRoot } from 'react-dom/client';
import { Redirect, Switch } from 'react-router-dom';
import { history, Route, Router } from '@dashboard/components/Router';
import { Theme } from './theme';
import { Toaster } from './toaster';
errorTracker.init(history);
const App = () => (
  <ApolloProvider client={client}>
    <Router>
      <Theme>
        <Shop>
          <Flags>
            <Boundary>
              <Routes />
            </Boundary>
          </Flags>
          <Toaster />
        </Shop>
      </Theme>
    </Router>
  </ApolloProvider>
);
const Orders = lazy(() => import('./orders'));
const Routes = () => {
  const user = useUser();
  return user ? <Layout><Switch><Route path="/x" component={X} /></Switch></Layout> : <Login />;
};
createRoot(document.querySelector('#dashboard-app')!).render(import.meta.env.DEV ? <StrictMode><App /></StrictMode> : <App />);`;
  const w = { file: '/app/src/warehouses/index.tsx', exportName: 'default', route: '/warehouses/V2FyZWhvdXNlOjE=', pattern: '/warehouses/' };

  it("keeps its router and every provider, and shows the widget where the app's pages were", () => {
    const e = widgetEntry('/app/src/index.tsx', saleorLike, w, 'r', { routerMajor: 5 });
    expect(e.router).toBe('react-router@5');
    expect(e.mountId).toBe('dashboard-app');
    expect(e.code).toContain('import { default as __CordonWidget } from "/app/src/warehouses/index.tsx";');
    expect(e.code).toContain('import { Route as __CordonRoute } from "react-router-dom";');
    expect(e.code).toMatch(/<Boundary>\s*<__CordonRoute path="\/warehouses\/" component=\{__CordonWidget\} \/>\s*<\/Boundary>/);
    expect(e.code).toContain('<Router>');
    expect(e.code).toContain('<Toaster />');
    // The app's own pages, sign-in gate included, are left defined but no longer shown.
    expect(e.code).toContain('<Layout><Switch>');
    expect(e.code).toContain('lazy(() => import("/app/src/orders"))');
  });

  it('uses the element it is told to', () => {
    const e = widgetEntry('/app/src/index.tsx', saleorLike, w, 'r', { routerMajor: 5, outlet: 'Shop' });
    expect(e.code).toMatch(/<Theme>\s*<__CordonRoute path="\/warehouses\/" component=\{__CordonWidget\} \/>\s*<\/Theme>/);
    expect(() => widgetEntry('/app/src/index.tsx', saleorLike, w, 'r', { routerMajor: 5, outlet: 'Nope' })).toThrow(/found no <Nope>/);
  });

  it('puts the widget in place of its Switch', () => {
    const main = `import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Switch } from 'react-router-dom';
createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <Nav />
    <Switch>
      <Route path="/a" component={A} />
    </Switch>
  </BrowserRouter>,
);`;
    const e = widgetEntry('/app/src/main.tsx', main, widget, 'r', { routerMajor: 5 });
    expect(e.code).toMatch(/<BrowserRouter>\s*<Nav \/>\s*<__CordonRoute path="\/teams\/:teamId\/alerts" component=\{__CordonWidget\} \/>\s*<\/BrowserRouter>/);
  });

  it('opens its history at the widget', async () => {
    const { historyShim } = await import('./root');
    const s = historyShim(w, '/app/node_modules/history/esm/history.js');
    expect(s).toContain('export * from "/app/node_modules/history/esm/history.js";');
    expect(s).toContain('export function createBrowserHistory() { return createMemoryHistory({ initialEntries: ["/warehouses/V2FyZWhvdXNlOjE="] }); }');
  });
});

describe("the app's own page", () => {
  it('lends the widget page its inline config scripts and the elements in its body', async () => {
    const { pageShell } = await import('./build');
    const s = pageShell(`<!doctype html><html><head><title>x</title><script>window.__CONFIG__ = { API_URL: "/graphql/" };</script>
<script src="/gtm.js"></script><script type="module">import "/src/x.ts"</script></head>
<body><div id="dashboard-app"></div><div id="portal"></div><!-- note --><script type="module" src="/src/index.tsx"></script></body></html>`);
    expect(s.headScripts).toEqual(['window.__CONFIG__ = { API_URL: "/graphql/" };']);
    expect(s.body).toBe('<div id="dashboard-app"></div><div id="portal"></div>');
  });
});
