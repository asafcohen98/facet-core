import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { vendorBackend } from './vendor-backend';

// No upstream proxy: the gallery talks to the Facet gateway with a scoped element session that the
// dev "vendor backend" (vendor-backend.ts) mints server-side.
export default defineConfig({
  plugins: [react(), vendorBackend()],
  server: { port: 5173, strictPort: true, host: '127.0.0.1' },
  preview: { port: 5173, strictPort: true, host: '127.0.0.1' },
});
