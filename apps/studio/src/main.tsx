import '@mantine/core/styles.css';
import { StrictMode, Suspense, lazy, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MantineProvider } from '@mantine/core';
import { tokenSets } from '@facet/tokens';
import { FacetThemeProvider } from '@facet/ui';
import { App } from './App';
import { Gallery } from './gallery/Gallery';
import { PERSONAS, type Persona } from './gallery/gateway';

// Loaded only on /mapping, so the vendor's Carbon CSS never reaches other Studio pages.
const MappingPreview = lazy(() => import('./mapping/MappingPreview').then((m) => ({ default: m.MappingPreview })));

const container = document.getElementById('root');
if (!container) throw new Error('#root not found');

type TokenSetName = keyof typeof tokenSets;
const names = Object.keys(tokenSets) as TokenSetName[];
const isName = (v: string | null): v is TokenSetName => v !== null && (names as string[]).includes(v);

function pinnedNow(): { now?: number } {
  const pinned = Number(new URLSearchParams(window.location.search).get('now'));
  return Number.isFinite(pinned) && pinned > 0 ? { now: pinned } : {};
}

function GalleryRoute() {
  const params = new URLSearchParams(window.location.search);
  const initial = params.get('tokens');
  const [name, setName] = useState<TokenSetName>(isName(initial) ? initial : 'facet');
  // `?now=` pins the clock for reproducible screenshots.
  const pinned = Number(params.get('now'));
  const now = Number.isFinite(pinned) && pinned > 0 ? pinned : undefined;
  const asParam = params.get('as');
  const [persona, setPersona] = useState<Persona>(PERSONAS.find((p) => p === asParam) ?? 'analyst');
  const setParam = (key: string, value: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set(key, value);
    window.history.replaceState(null, '', url);
  };
  const choosePersona = (p: Persona) => {
    setPersona(p);
    setParam('as', p);
  };
  const choose = (v: string) => {
    if (!isName(v)) return;
    setName(v);
    setParam('tokens', v);
  };
  return (
    <FacetThemeProvider tokens={tokenSets[name]}>
      <Gallery tokenSet={name} tokenSetNames={names} onTokenSet={choose} persona={persona} onPersona={choosePersona} {...(now === undefined ? {} : { now })} />
    </FacetThemeProvider>
  );
}

createRoot(container).render(
  <StrictMode>
    {window.location.pathname.startsWith('/gallery') ? (
      <GalleryRoute />
    ) : window.location.pathname.startsWith('/mapping') ? (
      <MantineProvider defaultColorScheme="light">
        <Suspense fallback={null}>
          <MappingPreview {...pinnedNow()} />
        </Suspense>
      </MantineProvider>
    ) : (
      <MantineProvider defaultColorScheme="light">
        <App />
      </MantineProvider>
    )}
  </StrictMode>,
);
