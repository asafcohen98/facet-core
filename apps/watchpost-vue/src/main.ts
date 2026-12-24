import { VueQueryPlugin } from '@tanstack/vue-query';
import { createPinia } from 'pinia';
import { createApp } from 'vue';
import App from './App.vue';
import { queryClient } from './query';
import { router } from './router';
import { track } from './telemetry';
import { theme } from './theme';
import './styles.css';

track('app_loaded');

const app = createApp(App);
app.use(createPinia());
app.use(VueQueryPlugin, { queryClient });
app.use(theme, { accent: '#0f766e' });
app.use(router);
app.mount('#app');
