/** Every service `pnpm dev` starts, with the URL that proves it is ready. */
export const services = [
  { name: 'gateway', url: 'http://127.0.0.1:4000/readyz' },
  { name: 'mcp-server', url: 'http://127.0.0.1:4100/readyz' },
  { name: 'demo-vendor-api', url: 'http://127.0.0.1:4200/readyz' },
  { name: 'studio', url: 'http://127.0.0.1:5173/' },
  { name: 'demo-vendor-ui', url: 'http://127.0.0.1:5174/' },
  { name: 'demo-customer', url: 'http://127.0.0.1:5175/' },
  { name: 'elements-origin', url: 'http://127.0.0.1:5176/mount.js' },
  { name: 'mcp-host', url: 'http://127.0.0.1:5177/' },
  { name: 'mcp-sandbox', url: 'http://127.0.0.1:5178/' },
] as const;
