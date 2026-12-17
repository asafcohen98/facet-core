import { services } from './services';

/** Waits until every service answers, so specs never race the stack's boot. */
export default async function globalSetup(): Promise<void> {
  const deadline = Date.now() + 120_000;
  for (const s of services) {
    for (;;) {
      try {
        const res = await fetch(s.url);
        if (res.ok) break;
      } catch {
        // not up yet
      }
      if (Date.now() > deadline) throw new Error(`${s.name} did not become ready at ${s.url}`);
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}
