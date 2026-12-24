import { mount } from 'svelte';
import App from './App.svelte';
import { track } from './telemetry';
import './styles.css';

track('app_loaded');

mount(App, { target: document.getElementById('app') as HTMLElement, props: { accent: '#0f766e' } });
