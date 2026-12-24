<script lang="ts">
  import { QueryClientProvider } from '@tanstack/svelte-query';
  import Router from 'svelte-spa-router';
  import { queryClient } from './query';
  import { routes } from './routes';
  import { provideTheme } from './theme';

  let { accent }: { accent: string } = $props();
  // svelte-ignore state_referenced_locally
  provideTheme(accent);
</script>

<!-- The whole product: a sidebar, several pages. Cordon lifts only the alerts table. -->
<QueryClientProvider client={queryClient}>
  <div class="shell">
    <nav>
      <a href="#/teams/northwind/alerts">Alerts</a> <a href="#/settings">Settings</a>
    </nav>
    <main>
      <Router {routes} />
    </main>
  </div>
</QueryClientProvider>
