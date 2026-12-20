import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { vendorBackend } from './vendor-backend';

// No upstream proxy: the gallery talks to the Facet gateway with a scoped element session that the
// dev "vendor backend" (vendor-backend.ts) mints server-side.
export default defineConfig({
  plugins: [react(), vendorBackend()],
  // A second Studio (the M4b sync test runs one next to `pnpm dev`) needs its own optimizer cache.
  ...(process.env.FACET_VITE_CACHE_DIR ? { cacheDir: process.env.FACET_VITE_CACHE_DIR } : {}),
  server: { port: 5173, strictPort: true, host: '127.0.0.1' },
  preview: { port: 5173, strictPort: true, host: '127.0.0.1' },
});
