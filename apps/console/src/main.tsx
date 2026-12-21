import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AdminApp } from './AdminApp';
import { App } from './App';
import { setProxyUrl } from './api';
import { runtimeConfig } from './runtime';
import { ssoConfigFromEnv } from './sso';
import './app.css';

// The console image reads its settings at start-up (cordon-config.json, written from the container's
// environment), so one image serves any company. Without that file, the build-time settings apply.
// With an IdP configured the console is the signed-in pilot console; without one, the demo harness.
const runtime = await runtimeConfig();
if (runtime.proxyUrl !== undefined) setProxyUrl(runtime.proxyUrl);
const sso = runtime.sso ?? ssoConfigFromEnv(import.meta.env as Record<string, string | undefined>);
const root = document.getElementById('root');
if (root !== null) createRoot(root).render(<StrictMode>{sso === undefined ? <App /> : <AdminApp config={sso} />}</StrictMode>);
