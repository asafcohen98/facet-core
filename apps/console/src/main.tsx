import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AdminApp } from './AdminApp';
import { App } from './App';
import { ssoConfigFromEnv } from './sso';
import './app.css';

// With an IdP configured at build time the console is the admin console only; without one, the demo harness.
const sso = ssoConfigFromEnv(import.meta.env as Record<string, string | undefined>);
const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<StrictMode>{sso === undefined ? <App /> : <AdminApp config={sso} />}</StrictMode>);
