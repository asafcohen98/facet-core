import '@mantine/core/styles.css';
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MantineProvider } from '@mantine/core';
import { tokenSets } from '@facet/tokens';
import { FacetThemeProvider } from '@facet/ui';
import { App } from './App';
import { Gallery } from './gallery/Gallery';

const container = document.getElementById('root');
if (!container) throw new Error('#root not found');

type TokenSetName = keyof typeof tokenSets;
const names = Object.keys(tokenSets) as TokenSetName[];
const isName = (v: string | null): v is TokenSetName => v !== null && (names as string[]).includes(v);

function GalleryRoute() {
  const params = new URLSearchParams(window.location.search);
  const initial = params.get('tokens');
  const [name, setName] = useState<TokenSetName>(isName(initial) ? initial : 'facet');
  // `?now=` pins the clock for reproducible screenshots.
  const pinned = Number(params.get('now'));
  const [now] = useState(() => (Number.isFinite(pinned) && pinned > 0 ? pinned : Date.now()));
  const choose = (v: string) => {
    if (!isName(v)) return;
    setName(v);
    const url = new URL(window.location.href);
    url.searchParams.set('tokens', v);
    window.history.replaceState(null, '', url);
  };
  return (
    <FacetThemeProvider tokens={tokenSets[name]}>
      <Gallery tokenSet={name} tokenSetNames={names} onTokenSet={choose} now={now} />
    </FacetThemeProvider>
  );
}

createRoot(container).render(
  <StrictMode>
    {window.location.pathname.startsWith('/gallery') ? (
      <GalleryRoute />
    ) : (
      <MantineProvider defaultColorScheme="light">
        <App />
      </MantineProvider>
    )}
  </StrictMode>,
);
