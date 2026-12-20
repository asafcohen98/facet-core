import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { customerBackend } from './customer-backend';

// Acme Bank's apps: a React app (index.html) and a plain HTML page (plain.html) embedding the same
// Halvard elements. The plain page loads mount.js from the elements origin.
const elements = process.env.FACET_ELEMENTS_URL ?? 'http://127.0.0.1:5176';

export default defineConfig({
  plugins: [react(), customerBackend()],
  define: { 'import.meta.env.VITE_FACET_ELEMENTS_URL': JSON.stringify(elements) },
  ...(process.env.FACET_VITE_CACHE_DIR ? { cacheDir: process.env.FACET_VITE_CACHE_DIR } : {}),
  build: { rollupOptions: { input: { react: resolve(import.meta.dirname, 'index.html'), plain: resolve(import.meta.dirname, 'plain.html') } } },
  server: { port: 5175, strictPort: true, host: '127.0.0.1' },
  preview: { port: 5175, strictPort: true, host: '127.0.0.1' },
});
