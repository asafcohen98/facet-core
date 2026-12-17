import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { components } from './catalog';

const container = document.getElementById('root');
if (!container) throw new Error('#root not found');

createRoot(container).render(
  <StrictMode>
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 24 }}>
      <h1>Halvard Security UI</h1>
      <p>Component library placeholder. Carbon components and Storybook arrive in M1.</p>
      <ul data-testid="component-catalog">
        {components.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
    </main>
  </StrictMode>,
);
