import { defineConfig, type ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';

// M2 only: the gallery reads the Halvard demo API through this proxy, which adds the API key in the
// dev-server process so it never reaches the browser (principle 2). From M3 the gateway issues scoped
// element sessions and this proxy goes away.
const halvardKey = process.env.HALVARD_API_KEY ?? 'hv_demo_acme_bank_local_only';
const halvardUrl = process.env.HALVARD_API_URL ?? 'http://127.0.0.1:4200';

const upstream: Record<string, ProxyOptions> = {
  '/upstream/halvard': {
    target: halvardUrl,
    changeOrigin: true,
    rewrite: (path) => path.replace(/^\/upstream\/halvard/, ''),
    configure: (proxy) => {
      proxy.on('proxyReq', (proxyReq, req, res) => {
        // Read-only in M2: anything but GET is refused and never reaches the upstream.
        if (req.method !== 'GET') {
          proxyReq.destroy();
          res.writeHead(405, { 'content-type': 'application/json', allow: 'GET' });
          res.end(JSON.stringify({ error: 'The M2 preview proxy is read-only. Writes go through the gateway from M3.' }));
          return;
        }
        proxyReq.removeHeader('cookie');
        proxyReq.setHeader('authorization', `Bearer ${halvardKey}`);
      });
    },
  },
};

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true, host: '127.0.0.1', proxy: upstream },
  preview: { port: 5173, strictPort: true, host: '127.0.0.1', proxy: upstream },
});
