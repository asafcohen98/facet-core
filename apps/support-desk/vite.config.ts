import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/** Extra Host headers Vite accepts (a preview's public hostnames, e.g. `.vercel.run`). */
const allowedHosts = process.env.FACET_ALLOWED_HOSTS?.split(',').filter(Boolean) ?? [];

export default defineConfig({ plugins: [react(), tailwindcss()], server: { allowedHosts }, preview: { allowedHosts } });
