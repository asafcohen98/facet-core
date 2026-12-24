<!--
  Stands in for svelte-spa-router's Router while a Svelte widget is built (see ../svelte.ts). It shows only
  the widget, with the params its page would have, inside the app's own components (and so their contexts:
  Svelte Query, the theme, i18n), and hides the rest of the app's layout around it. The router module's
  other exports are the real ones.
-->
<script module>
  import * as real from 'svelte-spa-router';

  export const router = real.router;
  export const push = real.push;
  export const pop = real.pop;
  export const replace = real.replace;
  export const link = real.link;
  export const restoreScroll = real.restoreScroll;
</script>

<script>
  import { onMount } from 'svelte';

  const slot = globalThis.__CORDON_SVELTE__;
  const Widget = slot.widget;
  let el;
  onMount(() => slot.isolate(el));
</script>

<div data-cordon-widget style="display: contents" bind:this={el}><Widget params={slot.params} /></div>
