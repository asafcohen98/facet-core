import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The portal is served by Acme's server (src/main.ts) from dist/; in development, run both and use :5185.
export default defineConfig({ plugins: [react(), tailwindcss()], server: { port: 5185, strictPort: true } });
