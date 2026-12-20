// Elements run under a CSP with Trusted Types and no eval: keep zod off its code-generating fast path
// (it otherwise probes `new Function`, which the CSP blocks and reports). Imported first by the element
// entry only; servers keep zod's JIT.
import { config } from 'zod';

config({ jitless: true });
