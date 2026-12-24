<script setup lang="ts">
import { RouterLink, RouterView } from 'vue-router';
</script>

<!-- The whole product: a sidebar, several pages. Cordon lifts only the alerts table. -->
<template>
  <div class="shell">
    <nav>
      <RouterLink to="/teams/northwind/alerts">Alerts</RouterLink> <RouterLink to="/settings">Settings</RouterLink>
    </nav>
    <main>
      <RouterView />
    </main>
  </div>
</template>
