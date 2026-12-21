// Waits until every service of the demo stack answers.
const SERVICES = [
  'http://127.0.0.1:4200/healthz', // billing API (the company's backend)
  'http://127.0.0.1:4000/healthz', // Cordon proxy
  'http://127.0.0.1:4100/healthz', // MCP Apps adapter
  'http://127.0.0.1:5177/', // reference MCP Apps host
  'http://127.0.0.1:5179/', // the company's own app, with the embed SDK
  'http://127.0.0.1:5173/', // console
];

export default async function globalSetup(): Promise<void> {
  const deadline = Date.now() + 120_000;
  for (const url of SERVICES) {
    for (;;) {
      try {
        if ((await fetch(url)).ok) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error(`service did not start: ${url}`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}
